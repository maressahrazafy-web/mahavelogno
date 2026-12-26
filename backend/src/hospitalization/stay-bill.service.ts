import { Injectable } from '@nestjs/common';
import type { Tx } from '../prisma/prisma.service.js';
import { InvoiceBuilder, type DraftLine } from '../billing/invoice-builder.service.js';
import { addDays, localDate, localDateTime } from '../common/time.js';
import type { Prisma } from '../generated/prisma/client.js';
import { inOrder } from '../common/in-order.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
const r2 = (x: number) => Math.round(x * 100) / 100;
const fr = (d: string) => d.split('-').reverse().join('/');

/**
 * Facture du séjour, tenue « au fil de l'eau » en brouillon puis émise à la sortie.
 * Elle est recalculée à partir du séjour lui-même :
 *  - journées : chaque jour entamé compte, sauf le jour de sortie (minimum 1 jour) ;
 *    le tarif est celui de la chambre occupée le soir de chaque jour ;
 *  - actes infirmiers facturables ;
 *  - médicaments administrés (sorties de stock) ;
 *  - analyses et examens d'imagerie demandés pendant le séjour.
 */
@Injectable()
export class StayBillService {
  constructor(private readonly invoices: InvoiceBuilder) {}

  /** Journées facturables, regroupées par tarif de chambre. */
  async roomDays(tx: Tx, stayId: string, final: boolean) {
    const stay = await tx.stay.findUniqueOrThrow({
      where: { id: stayId },
      include: { bedAssignments: { include: { bed: { include: { room: { include: { dailyAct: true } } } } }, orderBy: { startAt: 'asc' } } },
    });
    if (!stay.admittedAt || !stay.bedAssignments.length) return [];
    const fallback = await tx.medicalAct.findFirst({ where: { code: 'CH-STD' } });
    const start = localDate(stay.admittedAt);
    const end = final && stay.dischargedAt ? localDate(stay.dischargedAt) : localDate();
    const days: string[] = [];
    for (let d = start; final ? d < end : d <= end; d = addDays(d, 1)) days.push(d);
    if (!days.length) days.push(start);   // entrée et sortie le même jour : 1 journée
    const now = new Date();
    const groups = new Map<string, { act: { id: string; name: string; price: Prisma.Decimal }; days: string[] }>();
    for (const d of days) {
      let at = localDateTime(d, '23:59');
      if (at > now) at = now;
      if (stay.dischargedAt && at > stay.dischargedAt) at = new Date(stay.dischargedAt.getTime() - 1);
      const a = [...stay.bedAssignments].reverse().find((x) => x.startAt <= at) ?? stay.bedAssignments[0];
      const act = a.bed.room.dailyAct ?? fallback;
      if (!act) continue;
      const g = groups.get(act.id) ?? { act, days: [] };
      g.days.push(d);
      groups.set(act.id, g);
    }
    return [...groups.values()];
  }

  /** Recalcule la facture brouillon du séjour ; à la sortie (« final »), l'émet. */
  async sync(tx: Tx, stayId: string, userId: string, final = false) {
    const stay = await tx.stay.findUniqueOrThrow({ where: { id: stayId } });
    let inv = await tx.invoice.findFirst({ where: { stayId, kind: 'invoice', status: 'draft' } });
    if (!inv) {
      const ins = await this.invoices.insuranceOf(tx, stay.patientId);
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('FAC') AS no`;
      inv = await tx.invoice.create({
        data: { invoiceNo: no, facilityId: stay.facilityId, patientId: stay.patientId, stayId, patientInsuranceId: ins?.id ?? null, notes: `Séjour ${stay.stayNo}`, createdBy: userId },
      });
    }

    const lines: DraftLine[] = [];
    for (const g of await this.roomDays(tx, stayId, final)) {
      const period = g.days.length === 1 ? `le ${fr(g.days[0])}` : `du ${fr(g.days[0])} au ${fr(g.days[g.days.length - 1])}`;
      lines.push({ itemType: 'room_day', catalogId: g.act.id, sourceType: 'stay', sourceId: stayId,
        description: `${g.act.name} (${g.days.length} j, ${period})`, quantity: g.days.length, unitPrice: num(g.act.price) });
    }
    const acts = await tx.nursingAct.findMany({ where: { stayId, actId: { not: null } }, include: { act: true }, orderBy: { performedAt: 'asc' } });
    for (const a of acts) {
      lines.push({ itemType: 'nursing', catalogId: a.actId, sourceType: 'nursing_act', sourceId: a.id,
        description: `${a.act!.name} (${fr(localDate(a.performedAt))})`, quantity: 1, unitPrice: num(a.act!.price) });
    }
    const admins = await tx.medicationAdministration.findMany({ where: { stayId, status: 'given' }, select: { id: true } });
    if (admins.length) {
      const moves = await tx.stockMovement.findMany({
        where: { referenceType: 'medication_administration', referenceId: { in: admins.map((a) => a.id) } }, include: { batch: { include: { drug: true } } },
      });
      const byDrug = new Map<string, { drug: (typeof moves)[number]['batch']['drug']; qty: number }>();
      for (const m of moves) {
        const g = byDrug.get(m.batch.drugId) ?? { drug: m.batch.drug, qty: 0 };
        g.qty += -m.quantity;
        byDrug.set(m.batch.drugId, g);
      }
      for (const { drug, qty } of byDrug.values()) {
        if (qty > 0) lines.push({ itemType: 'drug', catalogId: drug.id, sourceType: 'stay_drug', sourceId: stayId,
          description: `${drug.name} (administré pendant le séjour)`, quantity: qty, unitPrice: num(drug.unitPrice) });
      }
    }
    // examens demandés pendant le séjour, s'ils ne sont pas déjà sur une autre facture
    const [labItems, imaging] = await inOrder([
      tx.labRequestItem.findMany({ where: { status: { not: 'cancelled' }, request: { stayId, status: { not: 'cancelled' } } }, include: { test: true, request: true } }),
      tx.imagingRequest.findMany({ where: { stayId, status: { not: 'cancelled' } }, include: { exam: true } }),
    ]);
    const ids = [...labItems.map((l) => l.id), ...imaging.map((r) => r.id)];
    const elsewhere = ids.length ? new Set((await tx.invoiceLine.findMany({
      where: { sourceId: { in: ids }, invoiceId: { not: inv.id }, invoice: { kind: 'invoice', status: { not: 'cancelled' } } }, select: { sourceId: true },
    })).map((l) => l.sourceId)) : new Set<string | null>();
    for (const l of labItems) if (!elsewhere.has(l.id)) {
      lines.push({ itemType: 'lab_test', catalogId: l.testId, sourceType: 'lab_request_item', sourceId: l.id, description: `Analyse : ${l.test.name}`, quantity: 1, unitPrice: num(l.price) });
    }
    for (const r of imaging) if (!elsewhere.has(r.id)) {
      lines.push({ itemType: 'imaging', catalogId: r.examId, sourceType: 'imaging_request', sourceId: r.id, description: `Imagerie : ${r.exam.name}`, quantity: 1, unitPrice: num(r.price) });
    }

    // Totaux et part de l'assurance (comme pour toute facture)
    const ins = inv.patientInsuranceId ? await tx.patientInsurance.findUnique({ where: { id: inv.patientInsuranceId } }) : null;
    const cov = ins ? num(ins.coveragePct) : 0;
    const withTotals = lines.map((l) => ({ ...l, lineTotal: r2(l.quantity * l.unitPrice) }));
    const subtotal = r2(withTotals.reduce((s, l) => s + l.lineTotal, 0));
    let insurerShare = Math.round((subtotal * cov) / 100);
    if (ins?.ceilingAmount != null) insurerShare = Math.min(insurerShare, num(ins.ceilingAmount));
    const patientShare = r2(subtotal - insurerShare);

    await tx.invoiceLine.deleteMany({ where: { invoiceId: inv.id } });
    if (withTotals.length) {
      await tx.invoiceLine.createMany({
        data: withTotals.map((l) => ({
          invoiceId: inv!.id, itemType: l.itemType, catalogId: l.catalogId ?? null, sourceType: l.sourceType ?? null, sourceId: l.sourceId ?? null,
          description: l.description.slice(0, 255), quantity: l.quantity, unitPrice: l.unitPrice, coveragePct: cov, lineTotal: l.lineTotal,
        })),
      });
    }
    await tx.invoice.update({
      where: { id: inv.id },
      data: {
        subtotal, discountAmount: 0, total: subtotal, insurerShare, patientShare,
        ...(final ? { status: patientShare === 0 ? 'paid' : 'issued', issuedAt: new Date() } : {}),
      },
    });
    if (final) await tx.nursingAct.updateMany({ where: { stayId, actId: { not: null } }, data: { isBilled: true } });
    return inv.id;
  }
}
