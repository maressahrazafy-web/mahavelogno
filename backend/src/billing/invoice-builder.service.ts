import { Injectable } from '@nestjs/common';
import type { Tx } from '../prisma/prisma.service.js';
import { localDate } from '../common/time.js';
import type { Prisma } from '../generated/prisma/client.js';

export interface DraftLine {
  itemType: 'consultation' | 'act' | 'drug' | 'lab_test' | 'imaging' | 'room_day' | 'nursing' | 'other';
  catalogId?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
}

export interface NewInvoice {
  facilityId: string;
  patientId: string | null;
  lines: DraftLine[];
  userId: string;
  useInsurance?: boolean;
  discountPct?: number;
  discountReason?: string;
  notes?: string;
}

const r2 = (x: number) => Math.round(x * 100) / 100;
const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));

/**
 * Création d'une facture émise, utilisée par la caisse et par la pharmacie.
 * Les prix sont figés sur les lignes ; la part de l'assurance (prise en charge
 * du patient, plafonnée) est calculée sur le total après remise.
 */
@Injectable()
export class InvoiceBuilder {
  /** Assurance principale valide aujourd'hui. */
  async insuranceOf(tx: Tx, patientId: string) {
    const today = new Date(`${localDate()}T00:00:00.000Z`);
    const rows = await tx.patientInsurance.findMany({
      where: { patientId, validFrom: { lte: today }, OR: [{ validTo: null }, { validTo: { gte: today } }], insurer: { isActive: true } },
      include: { insurer: true }, orderBy: [{ isPrimary: 'desc' }, { validFrom: 'desc' }],
    });
    return rows[0] ?? null;
  }

  async create(tx: Tx, x: NewInvoice) {
    const ins = x.patientId && x.useInsurance !== false ? await this.insuranceOf(tx, x.patientId) : null;
    const cov = ins ? num(ins.coveragePct) : 0;
    const lines = x.lines.map((l) => ({ ...l, lineTotal: r2(l.quantity * l.unitPrice) }));
    const subtotal = r2(lines.reduce((s, l) => s + l.lineTotal, 0));
    const discount = x.discountPct ? Math.round((subtotal * x.discountPct) / 100) : 0;
    const total = r2(subtotal - discount);
    let insurerShare = Math.round((total * cov) / 100);
    if (ins?.ceilingAmount != null) insurerShare = Math.min(insurerShare, num(ins.ceilingAmount));
    const patientShare = r2(total - insurerShare);

    const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('FAC') AS no`;
    const inv = await tx.invoice.create({
      data: {
        invoiceNo: no, facilityId: x.facilityId, patientId: x.patientId, patientInsuranceId: ins?.id ?? null,
        notes: x.notes ?? null, createdBy: x.userId,
      },
    });
    await tx.invoiceLine.createMany({
      data: lines.map((l) => ({
        invoiceId: inv.id, itemType: l.itemType, catalogId: l.catalogId ?? null, sourceType: l.sourceType ?? null, sourceId: l.sourceId ?? null,
        description: l.description.slice(0, 255), quantity: l.quantity, unitPrice: l.unitPrice, coveragePct: cov, lineTotal: l.lineTotal,
      })),
    });
    // Émission : la facture n'est plus modifiable (un trigger bloque les lignes)
    return tx.invoice.update({
      where: { id: inv.id },
      data: {
        status: patientShare === 0 ? 'paid' : 'issued', issuedAt: new Date(),
        subtotal, discountAmount: discount, total, insurerShare, patientShare,
        discountReason: discount ? x.discountReason ?? null : null, discountApprovedBy: discount ? x.userId : null,
      },
    });
  }
}
