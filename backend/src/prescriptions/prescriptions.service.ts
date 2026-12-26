import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { addDays, localDate, sqlDate } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { PrescriptionSafetyService, type PrescriptionAlert } from './prescription-safety.service.js';
import type { CheckPrescriptionDto, CreatePrescriptionDto } from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const STATUS_FR: Record<string, string> = {
  draft: 'Brouillon', active: 'Active', partially_dispensed: 'Partiellement délivrée', dispensed: 'Délivrée',
  cancelled: 'Annulée', expired: 'Expirée',
};

export const prescriptionInclude = {
  prescriber: true,
  patient: true,
  prescriptionLines: { include: { drug: true }, orderBy: { position: 'asc' } },
} satisfies Prisma.PrescriptionInclude;
type PrescriptionRow = Prisma.PrescriptionGetPayload<{ include: typeof prescriptionInclude }>;

@Injectable()
export class PrescriptionsService {
  constructor(private readonly prisma: PrismaService, private readonly safety: PrescriptionSafetyService) {}

  /** Vérification avant saisie : allergies, interactions, doublons, stock. */
  async check(dto: CheckPrescriptionDto) {
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    const drugs = await this.loadDrugs(dto.drugIds);
    const alerts = await this.safety.check(dto.patientId, drugs);
    return { canPrescribeWithoutJustification: !alerts.some((a) => a.level === 'blocking'), alerts };
  }

  /**
   * Création d'une ordonnance liée à une consultation ouverte.
   * Une alerte bloquante (allergie, contre-indication) exige « overrideReason »,
   * recopiée sur les lignes concernées pour la traçabilité.
   */
  async createForConsultation(consultationId: string, dto: CreatePrescriptionDto, user: AuthUser) {
    const c = await this.prisma.consultation.findUnique({ where: { id: consultationId } });
    if (!c) throw new NotFoundException('Consultation introuvable');
    if (c.status !== 'open') throw new ConflictException('La consultation est clôturée : l\'ordonnance doit être faite pendant la consultation');
    if (c.staffId !== user.staffId) throw new ForbiddenException('Seul le médecin de la consultation peut prescrire');

    return this.create({ patientId: c.patientId, prescriberId: c.staffId, consultationId: c.id }, dto);
  }

  /**
   * Ordonnance hospitalière (visite du médecin dans le service). Chaque ligne
   * (sauf « si besoin ») doit indiquer le nombre de prises par jour : le plan
   * d'administration infirmier est créé par « afterCreate ».
   */
  async createForStay(
    stayId: string, dto: CreatePrescriptionDto, user: AuthUser,
    afterCreate?: (tx: Tx, prescriptionId: string) => Promise<void>,
  ) {
    const stay = await this.prisma.stay.findUnique({ where: { id: stayId } });
    if (!stay) throw new NotFoundException('Séjour introuvable');
    if (stay.status !== 'admitted') throw new ConflictException('Le patient n\'est pas hospitalisé (séjour non admis ou terminé)');
    const staff = user.staffId ? await this.prisma.staff.findUnique({ where: { id: user.staffId } }) : null;
    if (!staff || !['doctor', 'midwife'].includes(staff.staffType)) throw new ForbiddenException('Seul un médecin ou une sage-femme peut prescrire');
    const missing = dto.lines.filter((l) => !l.isPrn && !l.timesPerDay);
    if (missing.length) throw new BadRequestException('Hospitalisation : indiquez le nombre de prises par jour (timesPerDay) de chaque médicament, ou « si besoin » (isPrn)');
    return this.create({ patientId: stay.patientId, prescriberId: staff.id, stayId }, dto, afterCreate);
  }

  private async create(
    origin: { patientId: string; prescriberId: string; consultationId?: string; stayId?: string },
    dto: CreatePrescriptionDto,
    afterCreate?: (tx: Tx, prescriptionId: string) => Promise<void>,
  ) {
    const ids = dto.lines.map((l) => l.drugId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Un même médicament apparaît deux fois dans l\'ordonnance');
    const drugs = await this.loadDrugs(ids);
    const alerts = await this.safety.check(origin.patientId, drugs);
    const blocking = alerts.filter((a) => a.level === 'blocking');
    if (blocking.length && !dto.overrideReason) {
      throw new UnprocessableEntityException({
        code: 'PRESCRIPTION_ALERT',
        message: 'Alerte de sécurité : modifiez l\'ordonnance, ou renvoyez-la avec une justification dans « overrideReason ».',
        alerts,
      });
    }
    const flagged = new Set(blocking.flatMap((a) => a.drugIds));
    const byId = new Map(drugs.map((d) => [d.id, d]));
    const validUntil = sqlDate(dto.validUntil ?? addDays(localDate(), 90));
    if (validUntil < sqlDate(localDate())) throw new BadRequestException('La date de fin de validité est déjà passée');

    const id = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('ORD') AS no`;
      const p = await tx.prescription.create({
        data: {
          prescriptionNo: no, patientId: origin.patientId, prescriberId: origin.prescriberId,
          consultationId: origin.consultationId ?? null, stayId: origin.stayId ?? null,
          status: 'active', validUntil, notes: dto.notes,
          prescriptionLines: {
            create: dto.lines.map((l, i) => ({
              drugId: l.drugId,
              dose: l.dose,
              route: l.route ?? byId.get(l.drugId)!.defaultRoute ?? 'oral',
              frequency: l.frequency,
              timesPerDay: l.timesPerDay,
              durationDays: l.durationDays,
              quantity: l.quantity,
              instructions: l.instructions,
              isSubstitutable: l.isSubstitutable ?? true,
              isPrn: l.isPrn ?? false,
              interactionOverrideReason: flagged.has(l.drugId) ? dto.overrideReason : null,
              position: i + 1,
            })),
          },
        },
      });
      if (afterCreate) await afterCreate(tx, p.id);
      return p.id;
    });
    return { ...(await this.findOne(id)), alerts };
  }

  async findOne(id: string) {
    const p = await this.prisma.prescription.findUnique({ where: { id }, include: prescriptionInclude });
    if (!p) throw new NotFoundException('Ordonnance introuvable');
    return this.map(p);
  }

  async cancel(id: string, reason: string, user: AuthUser) {
    const p = await this.prisma.prescription.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Ordonnance introuvable');
    if (p.prescriberId !== user.staffId) throw new ForbiddenException('Seul le prescripteur peut annuler l\'ordonnance');
    if (p.status !== 'active') throw new ConflictException(`Ordonnance « ${STATUS_FR[p.status]} » : annulation impossible`);
    await this.prisma.withAudit(async (tx) => {
      await tx.prescription.update({ where: { id }, data: { status: 'cancelled', cancelledReason: reason } });
      // ordonnance hospitalière : les prises à venir sont suspendues
      if (p.stayId) {
        await tx.medicationAdministration.updateMany({
          where: { status: 'scheduled', prescriptionLine: { prescriptionId: id } }, data: { status: 'held', notes: 'Prescription arrêtée par le médecin' },
        });
      }
    });
    return this.findOne(id);
  }

  map(p: PrescriptionRow, alerts?: PrescriptionAlert[]) {
    const dr = p.prescriber;
    return {
      id: p.id,
      prescriptionNo: p.prescriptionNo,
      status: p.status,
      statusLabel: STATUS_FR[p.status],
      issuedAt: p.issuedAt,
      validUntil: p.validUntil?.toISOString().slice(0, 10) ?? null,
      consultationId: p.consultationId,
      patient: { id: p.patient.id, patientNo: p.patient.patientNo, name: `${p.patient.lastName} ${p.patient.firstName}` },
      prescriber: { id: dr.id, name: `${dr.title ?? 'Dr'} ${dr.lastName} ${dr.firstName}`, licenseNo: dr.licenseNo },
      notes: p.notes,
      cancelledReason: p.cancelledReason,
      lines: p.prescriptionLines.map((l) => ({
        id: l.id,
        drug: { id: l.drug.id, code: l.drug.code, name: l.drug.name, dci: l.drug.dci, form: l.drug.form, strength: l.drug.strength },
        dose: l.dose, route: l.route, frequency: l.frequency, timesPerDay: l.timesPerDay, durationDays: l.durationDays,
        quantity: num(l.quantity), quantityDispensed: num(l.quantityDispensed), unit: l.drug.dispensingUnit,
        instructions: l.instructions, isSubstitutable: l.isSubstitutable, isPrn: l.isPrn,
        overrideReason: l.interactionOverrideReason,
      })),
      ...(alerts ? { alerts } : {}),
    };
  }

  private async loadDrugs(ids: string[]) {
    const drugs = await this.prisma.drug.findMany({ where: { id: { in: ids } } });
    const missing = ids.filter((id) => !drugs.some((d) => d.id === id));
    if (missing.length) throw new NotFoundException(`Médicament introuvable : ${missing.join(', ')}`);
    const inactive = drugs.filter((d) => !d.isActive);
    if (inactive.length) throw new BadRequestException(`Médicament retiré du catalogue : ${inactive.map((d) => d.name).join(', ')}`);
    return ids.map((id) => drugs.find((d) => d.id === id)!);
  }
}
