import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ageAt, paginate } from '../common/pagination.js';
import { addDays, localDate, localDateTime } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { InvoiceBuilder, type DraftLine } from './invoice-builder.service.js';
import type { CancelInvoiceDto, CreateInvoiceDto, DiscountDto, InvoicesQueryDto, SourceType } from './dto.js';
import { inOrder } from '../common/in-order.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;

export const INVOICE_STATUS_FR: Record<string, string> = {
  draft: 'Brouillon', issued: 'À payer', partially_paid: 'Payée en partie', paid: 'Payée', cancelled: 'Annulée',
};
export const METHOD_FR: Record<string, string> = {
  cash: 'Espèces', mvola: 'MVola', orange_money: 'Orange Money', airtel_money: 'Airtel Money', card: 'Carte bancaire', bank_transfer: 'Virement', cheque: 'Chèque',
};
const PAYMENT_STATUS_FR: Record<string, string> = { pending: 'En attente', succeeded: 'Encaissé', failed: 'Échoué', cancelled: 'Annulé', refunded: 'Remboursé' };
const ITEM_FR: Record<string, string> = {
  consultation: 'Consultation', act: 'Acte', drug: 'Médicament', lab_test: 'Analyse', imaging: 'Imagerie', room_day: 'Hospitalisation', nursing: 'Soins', other: 'Autre',
};
/** Prestations prises en compte pour la facturation : 90 derniers jours. */
const WINDOW_DAYS = 90;

export interface Billable extends DraftLine {
  sourceType: SourceType;
  sourceId: string;
  date: Date;
  reference: string;
  amount: number;
}

@Injectable()
export class BillingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly builder: InvoiceBuilder,
  ) {}

  // ------------------------------------------------------------------
  // Prestations à facturer
  // ------------------------------------------------------------------
  async billable(patientId: string) {
    const patient = await this.patient(patientId);
    const items = await this.collect(this.prisma, patientId);
    const ins = await this.builder.insuranceOf(this.prisma as unknown as Tx, patientId);
    const total = items.reduce((s, i) => s + i.amount, 0);
    const cov = ins ? num(ins.coveragePct) : 0;
    return {
      patient: { id: patient.id, patientNo: patient.patientNo, name: `${patient.lastName} ${patient.firstName}`, age: ageAt(patient.dob) },
      insurance: ins ? { insurer: ins.insurer.name, policyNo: ins.policyNo, coveragePct: cov, ceilingAmount: ins.ceilingAmount == null ? null : num(ins.ceilingAmount) } : null,
      items: items.map((i) => ({
        sourceType: i.sourceType, sourceId: i.sourceId, type: i.itemType, typeLabel: ITEM_FR[i.itemType], description: i.description,
        reference: i.reference, date: i.date, quantity: i.quantity, unitPrice: i.unitPrice, amount: i.amount,
      })),
      total,
      estimatedPatientShare: total - Math.min(Math.round((total * cov) / 100), ins?.ceilingAmount == null ? Infinity : num(ins.ceilingAmount)),
    };
  }

  async createInvoice(dto: CreateInvoiceDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    await this.patient(dto.patientId);
    if (dto.discountPct && !user.permissions.includes('billing:discount')) throw new ForbiddenException('Seul le responsable financier peut accorder une remise');
    if (dto.discountPct && !dto.discountReason) throw new BadRequestException('Indiquez le motif de la remise (discountReason)');
    const acts = dto.extraActs?.length
      ? await this.prisma.medicalAct.findMany({ where: { code: { in: dto.extraActs.map((a) => a.actCode) }, isActive: true } })
      : [];
    for (const a of dto.extraActs ?? []) if (!acts.some((x) => x.code === a.actCode)) throw new BadRequestException(`Acte « ${a.actCode} » inconnu (voir GET /billing/acts)`);

    const id = await this.prisma.withAudit(async (tx) => {
      // un seul encaissement à la fois par patient : pas de double facturation
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${dto.patientId}))`;
      const all = await this.collect(tx, dto.patientId);
      let chosen = all;
      if (dto.items) {
        const keys = dto.items.map((i) => `${i.sourceType}|${i.sourceId}`);
        if (new Set(keys).size !== keys.length) throw new BadRequestException('La même prestation apparaît deux fois');
        chosen = dto.items.map((ref) => {
          const it = all.find((x) => x.sourceType === ref.sourceType && x.sourceId === ref.sourceId);
          if (!it) throw new ConflictException(`Prestation déjà facturée ou introuvable (${ref.sourceType})`);
          return it;
        });
      }
      const lines: DraftLine[] = [
        ...chosen,
        ...(dto.extraActs ?? []).map((a) => {
          const act = acts.find((x) => x.code === a.actCode)!;
          return { itemType: act.category === 'nursing' ? 'nursing' as const : 'act' as const, catalogId: act.id, description: act.name, quantity: a.quantity ?? 1, unitPrice: num(act.price) };
        }),
      ];
      if (!lines.length) throw new ConflictException('Rien à facturer pour ce patient');
      const inv = await this.builder.create(tx, {
        facilityId: staff.facilityId, patientId: dto.patientId, lines, userId: user.id, useInsurance: dto.useInsurance,
        discountPct: dto.discountPct, discountReason: dto.discountReason, notes: dto.notes,
      });
      return inv.id;
    });
    return this.findOne(id);
  }

  async list(q: InvoicesQueryDto) {
    const where: Prisma.InvoiceWhereInput = {
      kind: 'invoice',
      ...(q.status ? { status: q.status } : q.unpaid ? { status: { in: ['issued', 'partially_paid'] } } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.q ? { invoiceNo: { contains: q.q, mode: 'insensitive' } } : {}),
      createdAt: {
        ...(q.from ? { gte: localDateTime(q.from, '00:00') } : {}),
        ...(q.to ? { lt: localDateTime(addDays(q.to, 1), '00:00') } : {}),
      },
    };
    const [rows, total] = await Promise.all([
      this.prisma.invoice.findMany({ where, include: { patient: true }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.invoice.count({ where }),
    ]);
    return paginate(rows.map((i) => ({
      id: i.id, invoiceNo: i.invoiceNo, status: i.status, statusLabel: INVOICE_STATUS_FR[i.status], issuedAt: i.issuedAt,
      patient: i.patient ? { id: i.patient.id, patientNo: i.patient.patientNo, name: `${i.patient.lastName} ${i.patient.firstName}` } : null,
      total: num(i.total), patientShare: num(i.patientShare), amountPaid: num(i.amountPaid), balance: num(i.patientShare) - num(i.amountPaid),
    })), total, q);
  }

  async findOne(id: string) {
    const i = await this.prisma.invoice.findUnique({
      where: { id },
      include: {
        patient: true, createdByUser: true, patientInsurance: { include: { insurer: true } },
        invoiceLines: { orderBy: { id: 'asc' } },
        payments: { include: { receivedByUser: true, refunds: true }, orderBy: { initiatedAt: 'asc' } },
      },
    });
    if (!i) throw new NotFoundException('Facture introuvable');
    const dispLineIds = i.invoiceLines.filter((l) => l.sourceType === 'dispensation_line' && l.sourceId).map((l) => l.sourceId!);
    const dispensations = dispLineIds.length
      ? await this.prisma.dispensation.findMany({ where: { dispensationLines: { some: { id: { in: dispLineIds } } } }, select: { id: true, dispensationNo: true, status: true } })
      : [];
    return {
      id: i.id, invoiceNo: i.invoiceNo, status: i.status, statusLabel: INVOICE_STATUS_FR[i.status],
      issuedAt: i.issuedAt, cancelledAt: i.cancelledAt, cancelReason: i.cancelReason, notes: i.notes,
      patient: i.patient ? { id: i.patient.id, patientNo: i.patient.patientNo, name: `${i.patient.lastName} ${i.patient.firstName}`, phone: i.patient.phone } : null,
      insurance: i.patientInsurance ? { insurer: i.patientInsurance.insurer.name, policyNo: i.patientInsurance.policyNo, coveragePct: num(i.patientInsurance.coveragePct) } : null,
      lines: i.invoiceLines.map((l) => ({
        id: l.id, type: l.itemType, typeLabel: ITEM_FR[l.itemType], description: l.description, quantity: num(l.quantity), unitPrice: num(l.unitPrice),
        lineTotal: num(l.lineTotal), sourceType: l.sourceType, sourceId: l.sourceId,
      })),
      subtotal: num(i.subtotal), discountAmount: num(i.discountAmount), discountReason: i.discountReason,
      total: num(i.total), insurerShare: num(i.insurerShare), patientShare: num(i.patientShare),
      amountPaid: num(i.amountPaid), balance: num(i.patientShare) - num(i.amountPaid),
      payments: i.payments.map((p) => ({
        id: p.id, receiptNo: p.receiptNo, method: p.method, methodLabel: METHOD_FR[p.method], amount: num(p.amount),
        refunded: p.refunds.reduce((s, r) => s + num(r.amount), 0),
        status: p.status, statusLabel: PAYMENT_STATUS_FR[p.status], paidAt: p.paidAt, payerPhone: p.payerPhone, providerRef: p.providerRef,
        receivedBy: p.receivedByUser?.email ?? null,
      })),
      dispensations: dispensations.map((d) => ({ ...d, statusLabel: d.status === 'awaiting_payment' ? 'En attente de paiement' : d.status === 'prepared' ? 'Payée, à remettre' : d.status === 'dispensed' ? 'Délivrée' : 'Annulée' })),
      createdBy: i.createdByUser?.email ?? null,
    };
  }

  /** Annulation d'une facture sans aucun paiement (sinon : remboursement d'abord). */
  async cancel(id: string, dto: CancelInvoiceDto, user: AuthUser) {
    await this.staffOf(user);
    const inv = await this.findOne(id);
    if (inv.status === 'cancelled') throw new ConflictException('Cette facture est déjà annulée');
    if (inv.amountPaid > 0) throw new ConflictException('Des paiements ont été encaissés : remboursez-les d\'abord (POST /billing/payments/{id}/refund)');
    if (inv.dispensations.some((d) => d.status === 'awaiting_payment')) {
      throw new ConflictException(`Facture de la pharmacie : annulez la délivrance ${inv.dispensations[0].dispensationNo} à la pharmacie (la facture sera annulée avec)`);
    }
    await this.prisma.withAudit((tx) => tx.invoice.update({ where: { id }, data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: dto.reason } }));
    return this.findOne(id);
  }

  /** Remise accordée par le responsable financier, avant tout paiement. */
  async applyDiscount(id: string, dto: DiscountDto, user: AuthUser) {
    const inv = await this.prisma.invoice.findUnique({ where: { id }, include: { patientInsurance: true, invoiceLines: true } });
    if (!inv) throw new NotFoundException('Facture introuvable');
    if (inv.status !== 'issued' || num(inv.amountPaid) > 0) throw new ConflictException('Une remise ne peut être accordée que sur une facture émise et pas encore payée');
    const subtotal = num(inv.subtotal);
    const discount = Math.round((subtotal * dto.discountPct) / 100);
    const total = subtotal - discount;
    const cov = inv.invoiceLines[0] ? num(inv.invoiceLines[0].coveragePct) : 0;
    let insurerShare = Math.round((total * cov) / 100);
    if (inv.patientInsurance?.ceilingAmount != null) insurerShare = Math.min(insurerShare, num(inv.patientInsurance.ceilingAmount));
    const patientShare = total - insurerShare;
    await this.prisma.withAudit((tx) => tx.invoice.update({
      where: { id },
      data: { discountAmount: discount, total, insurerShare, patientShare, discountReason: dto.reason, discountApprovedBy: user.id, ...(patientShare === 0 ? { status: 'paid' } : {}) },
    }));
    return this.findOne(id);
  }

  async acts() {
    const rows = await this.prisma.medicalAct.findMany({ where: { isActive: true }, orderBy: [{ category: 'asc' }, { code: 'asc' }] });
    return rows.map((a) => ({ id: a.id, code: a.code, name: a.name, category: a.category, price: num(a.price) }));
  }

  // ------------------------------------------------------------------
  // Recensement des prestations non facturées
  // ------------------------------------------------------------------
  async collect(db: Tx | PrismaService, patientId: string): Promise<Billable[]> {
    const since = localDateTime(addDays(localDate(), -WINDOW_DAYS), '00:00');
    const [consultations, labItems, imaging, certificates, dispLines, consActs, cert] = await inOrder([
      db.consultation.findMany({ where: { patientId, status: { not: 'cancelled' }, startedAt: { gte: since } }, include: { staff: true } }),
      db.labRequestItem.findMany({ where: { status: { not: 'cancelled' }, request: { patientId, status: { not: 'cancelled' }, requestedAt: { gte: since } } }, include: { test: true, request: true } }),
      db.imagingRequest.findMany({ where: { patientId, status: { not: 'cancelled' }, requestedAt: { gte: since } }, include: { exam: true } }),
      db.medicalCertificate.findMany({ where: { patientId, issuedAt: { gte: since } } }),
      db.dispensationLine.findMany({ where: { dispensation: { patientId, status: { not: 'cancelled' }, preparedAt: { gte: since } } }, include: { drug: true, batch: true, dispensation: true } }),
      db.medicalAct.findMany({ where: { category: 'consultation', isActive: true } }),
      db.medicalAct.findFirst({ where: { code: 'CERT', isActive: true } }),
    ]);
    const items: Billable[] = [];
    const add = (b: Omit<Billable, 'amount'>) => items.push({ ...b, amount: Math.round(b.quantity * b.unitPrice * 100) / 100 });
    for (const c of consultations) {
      const act = (c.consultationType === 'emergency' && consActs.find((a) => a.code === 'CONS-URG'))
        || consActs.find((a) => a.specialtyId && a.specialtyId === c.staff.specialtyId)
        || consActs.find((a) => a.code === 'CONS-MG');
      if (!act) continue;
      add({ sourceType: 'consultation', sourceId: c.id, itemType: 'consultation', catalogId: act.id, description: `${act.name} (${staffName(c.staff)})`,
        quantity: 1, unitPrice: num(act.price), date: c.startedAt, reference: 'Consultation' });
    }
    for (const l of labItems) {
      add({ sourceType: 'lab_request_item', sourceId: l.id, itemType: 'lab_test', catalogId: l.testId, description: `Analyse : ${l.test.name}`,
        quantity: 1, unitPrice: num(l.price), date: l.request.requestedAt, reference: l.request.requestNo });
    }
    for (const r of imaging) {
      add({ sourceType: 'imaging_request', sourceId: r.id, itemType: 'imaging', catalogId: r.examId, description: `Imagerie : ${r.exam.name}`,
        quantity: 1, unitPrice: num(r.price), date: r.requestedAt, reference: r.requestNo });
    }
    if (cert) for (const c of certificates) {
      add({ sourceType: 'medical_certificate', sourceId: c.id, itemType: 'act', catalogId: cert.id, description: cert.name,
        quantity: 1, unitPrice: num(cert.price), date: c.issuedAt, reference: c.certificateNo });
    }
    for (const l of dispLines) {
      add({ sourceType: 'dispensation_line', sourceId: l.id, itemType: 'drug', catalogId: l.drugId, description: `${l.drug.name} (lot ${l.batch.batchNo})`,
        quantity: l.quantity, unitPrice: num(l.unitPrice), date: l.dispensation.preparedAt, reference: l.dispensation.dispensationNo });
    }
    if (!items.length) return items;
    const billed = await db.invoiceLine.findMany({
      where: { sourceId: { in: items.map((i) => i.sourceId) }, invoice: { kind: 'invoice', status: { not: 'cancelled' } } },
      select: { sourceType: true, sourceId: true },
    });
    const done = new Set(billed.map((b) => `${b.sourceType}|${b.sourceId}`));
    return items.filter((i) => !done.has(`${i.sourceType}|${i.sourceId}`)).sort((a, b) => +a.date - +b.date);
  }

  private async patient(id: string) {
    const p = await this.prisma.patient.findFirst({ where: { id, deletedAt: null } });
    if (!p) throw new NotFoundException('Patient introuvable');
    return p;
  }

  async staffOf(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s;
  }
}
