import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException,
} from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PrescriptionSafetyService } from '../prescriptions/prescription-safety.service.js';
import { InvoiceBuilder } from '../billing/invoice-builder.service.js';
import { ageAt, paginate } from '../common/pagination.js';
import { addDays, localDateTime } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Drug, Prisma } from '../generated/prisma/client.js';
import { availableQty, dateIn, pickBatches, releaseExpiredReservations, todayDate, usable, available } from './stock-picker.js';
import type {
  CancelDispensationDto, DispensationsQueryDto, PharmacyPrescriptionsQueryDto, PrepareDispensationDto, ReturnDto,
} from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
/** Reste à servir en unités entières (une demi-unité restante ne peut pas être délivrée). */
const rest = (l: { quantity: Prisma.Decimal; quantityDispensed: Prisma.Decimal }) => Math.max(0, Math.floor(num(l.quantity) - num(l.quantityDispensed) + 1e-9));
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;
const drugLabel = (d: { name: string; strength: string | null }) => (d.strength && !d.name.includes(d.strength) ? `${d.name} ${d.strength}` : d.name);

export const DISP_STATUS_FR: Record<string, string> = {
  prepared: 'Préparée, à remettre', awaiting_payment: 'En attente de paiement', dispensed: 'Délivrée', cancelled: 'Annulée',
};
export const PRESC_STATUS_FR: Record<string, string> = {
  draft: 'Brouillon', active: 'À servir', partially_dispensed: 'Servie en partie', dispensed: 'Entièrement servie', cancelled: 'Annulée', expired: 'Expirée',
};
const ROUTE_FR: Record<string, string> = {
  oral: 'voie orale', iv: 'intraveineuse', im: 'intramusculaire', sc: 'sous-cutanée', topical: 'application locale', rectal: 'voie rectale',
  inhalation: 'inhalation', ophthalmic: 'collyre', otic: 'gouttes auriculaires', nasal: 'voie nasale', vaginal: 'voie vaginale', sublingual: 'sublinguale', other: 'autre',
};

const prescriptionInclude = {
  patient: { include: { allergies: { where: { isActive: true, allergenType: 'drug' } } } },
  prescriber: true,
  prescriptionLines: { include: { drug: true }, orderBy: { position: 'asc' } },
  dispensations: { where: { status: { in: ['prepared', 'awaiting_payment'] } }, select: { id: true, dispensationNo: true, status: true } },
} satisfies Prisma.PrescriptionInclude;
type FullPrescription = Prisma.PrescriptionGetPayload<{ include: typeof prescriptionInclude }>;

const dispensationInclude = {
  patient: true,
  pharmacist: true,
  prescription: { include: { prescriber: true } },
  dispensationLines: {
    include: {
      drug: true, batch: true, substitutedDrug: true, prescriptionLine: true,
      stockReservations: { where: { status: 'active' } },
    },
  },
} satisfies Prisma.DispensationInclude;
type FullDispensation = Prisma.DispensationGetPayload<{ include: typeof dispensationInclude }>;

interface Wanted { drug: Drug; qty: number; prescriptionLineId?: string; substitutedFrom?: Drug; batchId?: string; overridden?: boolean }

@Injectable()
export class DispensationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly safety: PrescriptionSafetyService,
    private readonly invoices: InvoiceBuilder,
  ) {}

  // ------------------------------------------------------------------
  // Ordonnances à servir
  // ------------------------------------------------------------------
  async listPrescriptions(q: PharmacyPrescriptionsQueryDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const s = q.q?.trim();
    const where: Prisma.PrescriptionWhereInput = {
      AND: [
        q.scope === 'all' ? {} : {
          stayId: null,   // ordonnances hospitalières : administrées par le service
          status: { in: ['active', 'partially_dispensed'] },
          OR: [{ validUntil: null }, { validUntil: { gte: todayDate() } }],
        },
        q.patientId ? { patientId: q.patientId } : {},
        s ? {
          OR: [
            { prescriptionNo: { contains: s, mode: 'insensitive' } },
            { patient: { patientNo: { contains: s, mode: 'insensitive' } } },
            ...s.split(/\s+/).map((w) => ({
              patient: { OR: [{ lastName: { contains: w, mode: 'insensitive' as const } }, { firstName: { contains: w, mode: 'insensitive' as const } }] },
            })),
          ],
        } : {},
      ],
    };
    const [rows, total] = await Promise.all([
      this.prisma.prescription.findMany({
        where, include: prescriptionInclude, orderBy: { issuedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      }),
      this.prisma.prescription.count({ where }),
    ]);
    const stock = await this.stockByDrug(staff.facilityId, [...new Set(rows.flatMap((r) => r.prescriptionLines.map((l) => l.drugId)))]);
    return paginate(rows.map((r) => {
      const left = r.prescriptionLines.filter((l) => rest(l) > 0);
      return {
        id: r.id, prescriptionNo: r.prescriptionNo, issuedAt: r.issuedAt, validUntil: r.validUntil, status: r.status, statusLabel: PRESC_STATUS_FR[r.status],
        patient: { id: r.patient.id, patientNo: r.patient.patientNo, name: `${r.patient.lastName} ${r.patient.firstName}`, age: ageAt(r.patient.dob), sex: r.patient.sex },
        prescriber: staffName(r.prescriber),
        drugs: r.prescriptionLines.map((l) => l.drug.code),
        linesToServe: left.length,
        allInStock: left.every((l) => (stock.get(l.drugId) ?? 0) >= rest(l)),
        hasAllergies: r.patient.allergies.length > 0,
        preparedDispensation: r.dispensations[0] ?? null,
      };
    }), total, q);
  }

  /** Ordonnance vue par la pharmacie : reste à servir, stock, lots proposés (FEFO), substituts possibles. */
  async prescriptionDetail(id: string, user: AuthUser) {
    const staff = await this.staffOf(user);
    await releaseExpiredReservations(this.prisma);
    const p = await this.loadPrescription(id);
    await this.audit.log({ action: 'read', entity: 'prescriptions', entityId: id, patientId: p.patientId, purpose: 'Délivrance à la pharmacie' });
    const today = todayDate();
    const expired = !!p.validUntil && p.validUntil < today;
    const lines = [];
    for (const l of p.prescriptionLines) {
      const remaining = rest(l);
      const batches = await this.prisma.stockBatch.findMany({
        where: { facilityId: staff.facilityId, drugId: l.drugId, qtyOnHand: { gt: 0 } }, orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }],
      });
      const okBatches = batches.filter((b) => usable(b) && available(b) > 0);
      const stock = okBatches.reduce((s, b) => s + available(b), 0);
      let left = Math.min(remaining, stock);
      const endOfTreatment = dateIn(l.durationDays ?? 0);
      const proposal = okBatches.flatMap((b) => {
        if (left <= 0) return [];
        const take = Math.min(available(b), left);
        left -= take;
        return [{
          batchId: b.id, batchNo: b.batchNo, expiryDate: b.expiryDate, take,
          warning: b.expiryDate < endOfTreatment ? `Ce lot expire avant la fin du traitement (${l.durationDays} jours)` : null,
        }];
      });
      const substitutes = l.isSubstitutable && remaining > 0 && stock < remaining
        ? (await this.prisma.drug.findMany({ where: { isActive: true, id: { not: l.drugId } } }))
          .filter((d) => norm(d.dci) === norm(l.drug.dci) && (d.strength ?? '') === (l.drug.strength ?? ''))
        : [];
      const subStock = await this.stockByDrug(staff.facilityId, substitutes.map((d) => d.id));
      lines.push({
        prescriptionLineId: l.id,
        drug: { id: l.drug.id, code: l.drug.code, name: drugLabel(l.drug), dci: l.drug.dci, form: l.drug.form, unit: l.drug.dispensingUnit, unitPrice: num(l.drug.unitPrice) },
        posology: this.posology(l),
        prescribed: num(l.quantity), dispensed: num(l.quantityDispensed), remaining,
        inStock: stock, enough: stock >= remaining,
        isSubstitutable: l.isSubstitutable,
        prescriberOverride: l.interactionOverrideReason,
        proposal,
        substitutes: substitutes.map((d) => ({ id: d.id, code: d.code, name: drugLabel(d), inStock: subStock.get(d.id) ?? 0 })).filter((d) => d.inStock > 0),
      });
    }
    return {
      id: p.id, prescriptionNo: p.prescriptionNo, status: p.status, statusLabel: expired && ['active', 'partially_dispensed'].includes(p.status) ? 'Expirée' : PRESC_STATUS_FR[p.status],
      issuedAt: p.issuedAt, validUntil: p.validUntil, expired, notes: p.notes,
      canDispense: !expired && ['active', 'partially_dispensed'].includes(p.status) && !p.dispensations.length,
      patient: {
        id: p.patient.id, patientNo: p.patient.patientNo, name: `${p.patient.lastName} ${p.patient.firstName}`, age: ageAt(p.patient.dob), sex: p.patient.sex,
        allergies: p.patient.allergies.map((a) => `${a.substance}${a.reaction ? ` (${a.reaction})` : ''}`),
      },
      prescriber: staffName(p.prescriber),
      preparedDispensation: p.dispensations[0] ?? null,
      lines,
      estimatedTotal: lines.reduce((s, l) => s + Math.min(l.remaining, l.inStock) * l.drug.unitPrice, 0),
    };
  }

  // ------------------------------------------------------------------
  // Préparation, délivrance
  // ------------------------------------------------------------------
  /**
   * Prépare une délivrance : choix des lots (FEFO), mise de côté du stock,
   * contrôle allergies / interactions. Avec « deliverNow », délivre aussitôt.
   */
  async prepare(dto: PrepareDispensationDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const payFirst = await this.paymentFirst(staff.facilityId);
    if (payFirst && dto.deliverNow) {
      throw new ConflictException({
        code: 'PAYMENT_REQUIRED',
        message: 'Le patient paie à la caisse avant de recevoir ses médicaments : préparez la délivrance (sans deliverNow), puis remettez-la une fois la facture payée',
      });
    }
    await releaseExpiredReservations(this.prisma);
    let patientId: string | null = dto.patientId ?? null;
    let prescription: FullPrescription | null = null;
    const wanted: Wanted[] = [];
    const skipped: { drug: string; remaining: number; reason: string }[] = [];

    if (dto.prescriptionId) {
      prescription = await this.loadPrescription(dto.prescriptionId);
      const p = prescription;
      if (dto.patientId && dto.patientId !== p.patientId) throw new BadRequestException('Cette ordonnance appartient à un autre patient');
      patientId = p.patientId;
      if (p.stayId) throw new ConflictException(`L'ordonnance ${p.prescriptionNo} est hospitalière : les médicaments sont administrés par le service (plan d'administration)`);
      if (p.status === 'dispensed') throw new ConflictException(`L'ordonnance ${p.prescriptionNo} est déjà entièrement servie`);
      if (!['active', 'partially_dispensed'].includes(p.status)) throw new ConflictException(`L'ordonnance ${p.prescriptionNo} est ${PRESC_STATUS_FR[p.status].toLowerCase()}`);
      if (p.validUntil && p.validUntil < todayDate()) {
        throw new ConflictException(`L'ordonnance ${p.prescriptionNo} a expiré le ${p.validUntil.toISOString().slice(0, 10).split('-').reverse().join('/')} : une nouvelle ordonnance est nécessaire`);
      }
      if (p.dispensations.length) {
        throw new ConflictException({
          code: 'DISPENSATION_PENDING', dispensationId: p.dispensations[0].id,
          message: `Une délivrance est déjà préparée pour cette ordonnance (${p.dispensations[0].dispensationNo}) : délivrez-la ou annulez-la`,
        });
      }
      if (!dto.lines) {
        for (const l of p.prescriptionLines) {
          const remaining = rest(l);
          if (remaining <= 0) continue;
          const stock = await availableQty(this.prisma, staff.facilityId, l.drugId);
          const qty = Math.min(remaining, stock);
          if (qty < remaining) skipped.push({ drug: drugLabel(l.drug), remaining: remaining - qty, reason: stock ? 'stock insuffisant' : 'rupture de stock' });
          if (qty > 0) wanted.push({ drug: l.drug, qty, prescriptionLineId: l.id, overridden: !!l.interactionOverrideReason });
        }
        if (!wanted.length) {
          throw new ConflictException(p.prescriptionLines.every((l) => rest(l) <= 0)
            ? 'Tout a déjà été servi'
            : 'Aucun médicament restant de cette ordonnance n\'est en stock');
        }
      } else {
        const seen = new Set<string>();
        for (const x of dto.lines) {
          if (!x.prescriptionLineId) throw new BadRequestException('Pour une ordonnance, indiquez la ligne servie (prescriptionLineId)');
          if (seen.has(x.prescriptionLineId)) throw new BadRequestException('La même ligne d\'ordonnance apparaît deux fois');
          seen.add(x.prescriptionLineId);
          const l = p.prescriptionLines.find((y) => y.id === x.prescriptionLineId);
          if (!l) throw new BadRequestException('Cette ligne ne fait pas partie de l\'ordonnance');
          const remaining = rest(l);
          if (x.quantity > remaining) {
            throw new BadRequestException(`${drugLabel(l.drug)} : il reste ${remaining} ${l.drug.dispensingUnit}(s) à servir, ${x.quantity} demandé(s)`);
          }
          let drug = l.drug;
          let substitutedFrom: Drug | undefined;
          if (x.drugId && x.drugId !== l.drugId) {
            if (!l.isSubstitutable) throw new BadRequestException(`${drugLabel(l.drug)} : le prescripteur a interdit la substitution`);
            const sub = await this.prisma.drug.findFirst({ where: { id: x.drugId, isActive: true } });
            if (!sub) throw new BadRequestException('Médicament de substitution introuvable');
            if (norm(sub.dci) !== norm(l.drug.dci) || (sub.strength ?? '') !== (l.drug.strength ?? '')) {
              throw new BadRequestException(`Substitution impossible : ${drugLabel(sub)} n'a pas la même DCI et le même dosage que ${drugLabel(l.drug)}`);
            }
            drug = sub;
            substitutedFrom = l.drug;
          }
          wanted.push({ drug, qty: x.quantity, prescriptionLineId: l.id, substitutedFrom, batchId: x.batchId, overridden: !!l.interactionOverrideReason && !substitutedFrom });
        }
      }
    } else {
      // Vente libre au comptoir
      if (!dto.lines?.length) throw new BadRequestException('Vente libre : indiquez les médicaments et les quantités');
      if (patientId && !(await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } }))) throw new NotFoundException('Patient introuvable');
      const seen = new Set<string>();
      for (const x of dto.lines) {
        if (x.prescriptionLineId) throw new BadRequestException('Une ligne d\'ordonnance demande aussi prescriptionId');
        if (!x.drugId) throw new BadRequestException('Vente libre : indiquez le médicament (drugId)');
        if (seen.has(x.drugId)) throw new BadRequestException('Le même médicament apparaît deux fois');
        seen.add(x.drugId);
        const drug = await this.prisma.drug.findFirst({ where: { id: x.drugId, isActive: true } });
        if (!drug) throw new BadRequestException('Médicament introuvable');
        if (drug.requiresPrescription || drug.isControlled) throw new ForbiddenException(`${drugLabel(drug)} est délivré uniquement sur ordonnance`);
        wanted.push({ drug, qty: x.quantity, batchId: x.batchId });
      }
    }

    // Contrôle de sécurité à la délivrance
    let alerts: Awaited<ReturnType<PrescriptionSafetyService['check']>> = [];
    if (patientId) {
      const drugs = [...new Map(wanted.map((w) => [w.drug.id, w.drug])).values()];
      alerts = (await this.safety.check(patientId, drugs, prescription?.id)).filter((a) => a.type !== 'out_of_stock');
      const blocking = alerts.filter((a) => a.level === 'blocking' && !a.drugIds.every((id) => wanted.some((w) => w.drug.id === id && w.overridden)));
      if (blocking.length && !dto.overrideReason) {
        throw new UnprocessableEntityException({
          code: 'DISPENSATION_ALERT',
          message: 'Alerte de sécurité : vérifiez avec le prescripteur, puis justifiez la délivrance (overrideReason)',
          alerts: blocking,
        });
      }
    }

    const hours = await this.reservationHours(staff.facilityId);
    const id = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('DSP') AS no`;
      const d = await tx.dispensation.create({
        data: {
          dispensationNo: no, facilityId: staff.facilityId, patientId, prescriptionId: prescription?.id ?? null, pharmacistId: staff.id,
          interactionOverrideReason: dto.overrideReason ?? null, notes: dto.notes ?? null,
        },
      });
      const expiresAt = new Date(Date.now() + hours * 3_600_000);
      for (const w of wanted) {
        for (const pick of await pickBatches(tx, staff.facilityId, w.drug, w.qty, { batchId: w.batchId, lock: true })) {
          const line = await tx.dispensationLine.create({
            data: {
              dispensationId: d.id, prescriptionLineId: w.prescriptionLineId ?? null, drugId: w.drug.id, batchId: pick.batch.id,
              quantity: pick.take, unitPrice: w.drug.unitPrice, substitutedDrugId: w.substitutedFrom?.id ?? null,
            },
          });
          await tx.stockReservation.create({
            data: {
              batchId: pick.batch.id, prescriptionLineId: w.prescriptionLineId ?? null, dispensationLineId: line.id,
              quantity: pick.take, expiresAt, createdBy: user.id,
            },
          });
        }
      }
      if (dto.deliverNow) await this.deliverInTx(tx, d.id, user);
      else if (payFirst) {
        // Facture émise tout de suite : le patient va la payer à la caisse
        const lines = await tx.dispensationLine.findMany({ where: { dispensationId: d.id }, include: { drug: true, batch: true } });
        const inv = await this.invoices.create(tx, {
          facilityId: staff.facilityId, patientId, userId: user.id, notes: `Pharmacie : ${no}`,
          lines: lines.map((l) => ({
            itemType: 'drug' as const, catalogId: l.drugId, sourceType: 'dispensation_line', sourceId: l.id,
            description: `${drugLabel(l.drug)} (lot ${l.batch.batchNo})`, quantity: l.quantity, unitPrice: num(l.unitPrice),
          })),
        });
        // entièrement pris en charge par l'assurance : rien à payer, directement « à remettre »
        if (inv.status !== 'paid') await tx.dispensation.update({ where: { id: d.id }, data: { status: 'awaiting_payment' } });
      }
      return d.id;
    });
    return {
      ...(await this.findOne(id)),
      alerts: alerts.map((a) => ({ level: a.level, type: a.type, message: a.message })),
      notServed: skipped,
    };
  }

  /** Remise au patient : sortie de stock par lot, ordonnance mise à jour. */
  async deliver(id: string, user: AuthUser) {
    await this.staffOf(user);
    const d = await this.load(id);
    if (d.status === 'dispensed') throw new ConflictException('Cette délivrance a déjà été remise au patient');
    if (d.status === 'cancelled') throw new ConflictException('Cette délivrance est annulée');
    const inv = await this.invoiceOf(d.id);
    if (d.status === 'awaiting_payment' || (inv && inv.status !== 'paid')) {
      if (!inv || inv.status !== 'paid') {
        throw new ConflictException({
          code: 'PAYMENT_REQUIRED', invoiceId: inv?.id, invoiceNo: inv?.invoiceNo,
          balance: inv ? num(inv.patientShare) - num(inv.amountPaid) : null,
          message: `Facture ${inv?.invoiceNo ?? ''} non payée : le patient doit d'abord régler ${inv ? num(inv.patientShare) - num(inv.amountPaid) : ''} Ar à la caisse`,
        });
      }
    }
    if (d.prescription && ['cancelled', 'expired'].includes(d.prescription.status)) {
      throw new ConflictException(`L'ordonnance ${d.prescription.prescriptionNo} a été ${d.prescription.status === 'cancelled' ? 'annulée' : 'déclarée expirée'} entre-temps`);
    }
    await this.prisma.withAudit((tx) => this.deliverInTx(tx, id, user));
    return this.findOne(id);
  }

  async cancel(id: string, dto: CancelDispensationDto, user: AuthUser) {
    await this.staffOf(user);
    const d = await this.load(id);
    if (!['prepared', 'awaiting_payment'].includes(d.status)) {
      throw new ConflictException(d.status === 'dispensed'
        ? 'Les médicaments ont déjà été remis : enregistrez plutôt un retour'
        : 'Cette délivrance est déjà annulée');
    }
    const inv = await this.invoiceOf(id);
    if (inv && num(inv.amountPaid) > 0) {
      throw new ConflictException(`La facture ${inv.invoiceNo} a déjà été payée (${num(inv.amountPaid)} Ar) : faites rembourser le patient à la caisse avant d'annuler`);
    }
    await this.prisma.withAudit(async (tx) => {
      if (inv) await tx.invoice.update({ where: { id: inv.id }, data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: `Délivrance annulée : ${dto.reason}`.slice(0, 255) } });
      await tx.stockReservation.updateMany({
        where: { dispensationLine: { dispensationId: id }, status: 'active' }, data: { status: 'released', closedAt: new Date() },
      });
      await tx.dispensation.update({
        where: { id }, data: { status: 'cancelled', notes: [d.notes, `Annulée : ${dto.reason}`].filter(Boolean).join('\n') },
      });
    });
    return this.findOne(id);
  }

  /** Retour de médicaments par le patient : remis en stock dans leur lot d'origine. */
  async returnItems(id: string, dto: ReturnDto, user: AuthUser) {
    await this.staffOf(user);
    const d = await this.load(id);
    if (d.status !== 'dispensed') throw new ConflictException('Seule une délivrance remise au patient peut faire l\'objet d\'un retour');
    const returned = await this.returnedByLine(d.dispensationLines.map((l) => l.id));
    const seen = new Set<string>();
    const plan = dto.lines.map((x) => {
      if (seen.has(x.dispensationLineId)) throw new BadRequestException('La même ligne apparaît deux fois');
      seen.add(x.dispensationLineId);
      const l = d.dispensationLines.find((y) => y.id === x.dispensationLineId);
      if (!l) throw new BadRequestException('Cette ligne ne fait pas partie de la délivrance');
      const max = l.quantity - (returned.get(l.id) ?? 0);
      if (x.quantity > max) throw new BadRequestException(`${drugLabel(l.drug)} (lot ${l.batch.batchNo}) : au plus ${max} ${l.drug.dispensingUnit}(s) peuvent être rendus`);
      return { l, qty: x.quantity };
    });
    await this.prisma.withAudit(async (tx) => {
      for (const { l, qty } of plan) {
        await tx.stockMovement.create({
          data: { batchId: l.batchId, movementType: 'return_patient', quantity: qty, referenceType: 'dispensation_line', referenceId: l.id, reason: dto.reason, performedBy: user.id },
        });
        if (l.prescriptionLineId) await tx.prescriptionLine.update({ where: { id: l.prescriptionLineId }, data: { quantityDispensed: { decrement: qty } } });
      }
      if (d.prescriptionId) await this.recomputePrescription(tx, d.prescriptionId);
    });
    return this.findOne(id);
  }

  async list(q: DispensationsQueryDto) {
    const where: Prisma.DispensationWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.prescriptionId ? { prescriptionId: q.prescriptionId } : {}),
      preparedAt: {
        ...(q.from ? { gte: localDateTime(q.from, '00:00') } : {}),
        ...(q.to ? { lt: localDateTime(addDays(q.to, 1), '00:00') } : {}),
      },
    };
    const [rows, total] = await Promise.all([
      this.prisma.dispensation.findMany({
        where, orderBy: { preparedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { patient: true, pharmacist: true, prescription: true, dispensationLines: { include: { drug: true } } },
      }),
      this.prisma.dispensation.count({ where }),
    ]);
    return paginate(rows.map((d) => ({
      id: d.id, dispensationNo: d.dispensationNo, status: d.status, statusLabel: DISP_STATUS_FR[d.status], preparedAt: d.preparedAt, dispensedAt: d.dispensedAt,
      patient: d.patient ? { id: d.patient.id, patientNo: d.patient.patientNo, name: `${d.patient.lastName} ${d.patient.firstName}` } : null,
      prescriptionNo: d.prescription?.prescriptionNo ?? null, counterSale: !d.prescriptionId,
      pharmacist: staffName(d.pharmacist),
      drugs: [...new Set(d.dispensationLines.map((l) => l.drug.code))],
      total: d.dispensationLines.reduce((s, l) => s + l.quantity * num(l.unitPrice), 0),
    })), total, q);
  }

  async findOne(id: string) {
    const d = await this.load(id);
    const returned = await this.returnedByLine(d.dispensationLines.map((l) => l.id));
    const lines = d.dispensationLines.map((l) => {
      const back = returned.get(l.id) ?? 0;
      const posology = l.prescriptionLine ? this.posology(l.prescriptionLine) : null;
      return {
        id: l.id, prescriptionLineId: l.prescriptionLineId,
        drug: { id: l.drug.id, code: l.drug.code, name: drugLabel(l.drug), dci: l.drug.dci, unit: l.drug.dispensingUnit },
        batchNo: l.batch.batchNo, expiryDate: l.batch.expiryDate,
        quantity: l.quantity, returned: back, unitPrice: num(l.unitPrice), amount: (l.quantity - back) * num(l.unitPrice),
        substitutedFrom: l.substitutedDrug ? drugLabel(l.substitutedDrug) : null,
        posology,
        label: `${drugLabel(l.drug).toUpperCase()} — ${posology?.text ?? 'selon conseil du pharmacien'}`,
      };
    });
    const inv = await this.invoiceOf(d.id);
    const reservedUntil = d.dispensationLines.flatMap((l) => l.stockReservations).map((r) => r.expiresAt).sort((a, b) => +a - +b)[0] ?? null;
    return {
      id: d.id, dispensationNo: d.dispensationNo, status: d.status, statusLabel: DISP_STATUS_FR[d.status],
      preparedAt: d.preparedAt, dispensedAt: d.dispensedAt, reservedUntil: d.status === 'prepared' ? reservedUntil : null,
      counterSale: !d.prescriptionId,
      patient: d.patient ? { id: d.patient.id, patientNo: d.patient.patientNo, name: `${d.patient.lastName} ${d.patient.firstName}`, age: ageAt(d.patient.dob), sex: d.patient.sex } : null,
      prescription: d.prescription ? { id: d.prescription.id, prescriptionNo: d.prescription.prescriptionNo, status: d.prescription.status, statusLabel: PRESC_STATUS_FR[d.prescription.status], prescriber: staffName(d.prescription.prescriber) } : null,
      pharmacist: staffName(d.pharmacist),
      overrideReason: d.interactionOverrideReason, notes: d.notes,
      invoice: inv ? {
        id: inv.id, invoiceNo: inv.invoiceNo, status: inv.status, total: num(inv.total), patientShare: num(inv.patientShare),
        amountPaid: num(inv.amountPaid), balance: num(inv.patientShare) - num(inv.amountPaid),
      } : null,
      lines,
      total: lines.reduce((s, l) => s + l.amount, 0),
    };
  }

  // ------------------------------------------------------------------
  // Outils internes
  // ------------------------------------------------------------------
  private async deliverInTx(tx: Tx, id: string, user: AuthUser) {
    const d = await tx.dispensation.findUniqueOrThrow({
      where: { id }, include: { dispensationLines: { include: { drug: true, stockReservations: { where: { status: 'active' } } } } },
    });
    const today = todayDate();
    for (const l of d.dispensationLines) {
      await tx.$queryRaw`SELECT id FROM stock_batches WHERE id = ${l.batchId}::uuid FOR UPDATE`;
      const b = await tx.stockBatch.findUniqueOrThrow({ where: { id: l.batchId } });
      if (b.isQuarantined) throw new ConflictException(`Le lot ${b.batchNo} (${l.drug.name}) a été bloqué entre-temps : annulez puis préparez à nouveau`);
      if (b.expiryDate <= today) throw new ConflictException(`Le lot ${b.batchNo} (${l.drug.name}) est périmé : annulez puis préparez à nouveau`);
      const mine = l.stockReservations.reduce((s, r) => s + r.quantity, 0);
      const others = b.qtyReserved - mine;
      if (b.qtyOnHand - others < l.quantity) {
        throw new ConflictException(`La mise de côté a expiré et le lot ${b.batchNo} (${l.drug.name}) n'a plus assez de stock : annulez puis préparez à nouveau`);
      }
      // la mise de côté est consommée avant la sortie, pour que « réservé ≤ en stock » reste vrai
      await tx.stockReservation.updateMany({ where: { dispensationLineId: l.id, status: 'active' }, data: { status: 'consumed', closedAt: new Date() } });
      await tx.stockMovement.create({
        data: { batchId: l.batchId, movementType: 'dispensation', quantity: -l.quantity, referenceType: 'dispensation_line', referenceId: l.id, performedBy: user.id },
      });
      if (l.prescriptionLineId) await tx.prescriptionLine.update({ where: { id: l.prescriptionLineId }, data: { quantityDispensed: { increment: l.quantity } } });
    }
    await tx.dispensation.update({ where: { id }, data: { status: 'dispensed', dispensedAt: new Date() } });
    if (d.prescriptionId) await this.recomputePrescription(tx, d.prescriptionId);
  }

  /** Facture (non annulée) d'une délivrance. */
  private async invoiceOf(dispensationId: string) {
    const line = await this.prisma.invoiceLine.findFirst({
      where: { sourceType: 'dispensation_line', sourceId: { in: (await this.prisma.dispensationLine.findMany({ where: { dispensationId }, select: { id: true } })).map((l) => l.id) }, invoice: { status: { not: 'cancelled' } } },
      include: { invoice: true },
    });
    return line?.invoice ?? null;
  }

  /** Paramètre « pharmacy.payment_before_dispensing » (oui par défaut). */
  private async paymentFirst(facilityId: string): Promise<boolean> {
    const rows = await this.prisma.setting.findMany({ where: { key: 'pharmacy.payment_before_dispensing', OR: [{ facilityId }, { facilityId: null }] } });
    const v = (rows.find((x) => x.facilityId === facilityId) ?? rows[0])?.value;
    return v === undefined ? true : v !== false;
  }

  private async recomputePrescription(tx: Tx, prescriptionId: string) {
    const p = await tx.prescription.findUniqueOrThrow({ where: { id: prescriptionId }, include: { prescriptionLines: true } });
    if (['cancelled', 'draft'].includes(p.status)) return;
    const full = p.prescriptionLines.every((l) => rest(l) <= 0);
    const some = p.prescriptionLines.some((l) => num(l.quantityDispensed) > 0);
    const status = full ? 'dispensed' : some ? 'partially_dispensed' : 'active';
    if (status !== p.status) await tx.prescription.update({ where: { id: prescriptionId }, data: { status } });
  }

  private posology(l: { dose: string; frequency: string; durationDays: number | null; instructions: string | null; route: string; isPrn: boolean }) {
    const parts = [l.dose, l.frequency, l.durationDays ? `pendant ${l.durationDays} jour${l.durationDays > 1 ? 's' : ''}` : null, l.isPrn ? 'si besoin' : null];
    const text = parts.filter(Boolean).join(', ') + (l.instructions ? `. ${l.instructions}` : '');
    return { dose: l.dose, frequency: l.frequency, durationDays: l.durationDays, route: ROUTE_FR[l.route] ?? l.route, instructions: l.instructions, text };
  }

  private async returnedByLine(lineIds: string[]) {
    if (!lineIds.length) return new Map<string, number>();
    const rows = await this.prisma.stockMovement.groupBy({
      by: ['referenceId'], where: { referenceType: 'dispensation_line', referenceId: { in: lineIds }, movementType: 'return_patient' }, _sum: { quantity: true },
    });
    return new Map(rows.map((r) => [r.referenceId!, r._sum.quantity ?? 0]));
  }

  private async stockByDrug(facilityId: string, drugIds: string[]) {
    const out = new Map<string, number>();
    if (!drugIds.length) return out;
    const batches = await this.prisma.stockBatch.findMany({ where: { facilityId, drugId: { in: drugIds }, isQuarantined: false, expiryDate: { gt: todayDate() } } });
    for (const b of batches) out.set(b.drugId, (out.get(b.drugId) ?? 0) + Math.max(0, available(b)));
    return out;
  }

  private async loadPrescription(id: string): Promise<FullPrescription> {
    const p = await this.prisma.prescription.findUnique({ where: { id }, include: prescriptionInclude });
    if (!p) throw new NotFoundException('Ordonnance introuvable');
    return p;
  }

  private async load(id: string): Promise<FullDispensation> {
    const d = await this.prisma.dispensation.findUnique({ where: { id }, include: dispensationInclude });
    if (!d) throw new NotFoundException('Délivrance introuvable');
    return d;
  }

  private async staffOf(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s;
  }

  private async reservationHours(facilityId: string): Promise<number> {
    const rows = await this.prisma.setting.findMany({ where: { key: 'pharmacy.reservation_hours', OR: [{ facilityId }, { facilityId: null }] } });
    const v = Number((rows.find((x) => x.facilityId === facilityId) ?? rows[0])?.value ?? 24);
    return Number.isFinite(v) && v > 0 ? v : 24;
  }
}
