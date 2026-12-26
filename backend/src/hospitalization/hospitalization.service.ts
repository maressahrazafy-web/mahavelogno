import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { BillingService } from '../billing/billing.service.js';
import { ageAt } from '../common/pagination.js';
import { localDate } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { StayBillService } from './stay-bill.service.js';
import type { AdmitDto, BedStatusDto, CancelStayDto, DischargeDto, RequestStayDto, StaysQueryDto, BedTransferDto } from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;

export const STAY_FR: Record<string, string> = { requested: 'Demande d\'admission', admitted: 'Hospitalisé', discharged: 'Sorti', cancelled: 'Annulé' };
export const BED_FR: Record<string, string> = {
  available: 'Libre', occupied: 'Occupé', reserved: 'Réservé', cleaning: 'À nettoyer', maintenance: 'En réparation', out_of_service: 'Hors service',
};
const ADMISSION_FR: Record<string, string> = { scheduled: 'Programmée', emergency: 'Urgence', transfer_in: 'Transfert entrant', maternity: 'Maternité' };
const DISCHARGE_FR: Record<string, string> = {
  home: 'Retour à domicile', transfer_out: 'Transfert vers un autre établissement', against_medical_advice: 'Sortie contre avis médical', deceased: 'Décès', escaped: 'Fugue',
};
const ROOM_FR: Record<string, string> = {
  standard: 'Standard', double: 'Double', private: 'Individuelle', vip: 'VIP', icu: 'Soins intensifs', maternity: 'Maternité', pediatric: 'Pédiatrie', isolation: 'Isolement', observation: 'Observation',
};
const days = (from: Date, to = new Date()) => Math.max(1, Math.round((new Date(`${localDate(to)}T00:00:00Z`).getTime() - new Date(`${localDate(from)}T00:00:00Z`).getTime()) / 86_400_000) + 1);

@Injectable()
export class HospitalizationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly bill: StayBillService,
    private readonly billing: BillingService,
  ) {}

  // ------------------------------------------------------------------
  // Plan des lits
  // ------------------------------------------------------------------
  async beds(user: AuthUser, departmentCode?: string) {
    const staff = await this.staffOf(user);
    const rooms = await this.prisma.room.findMany({
      where: { facilityId: staff.facilityId, isActive: true, ...(departmentCode ? { department: { code: departmentCode } } : {}) },
      include: {
        department: true, dailyAct: true,
        beds: {
          orderBy: { label: 'asc' },
          include: { bedAssignments: { where: { endAt: null }, include: { stay: { include: { patient: true, attendingDoctor: true } } } } },
        },
      },
      orderBy: { roomNo: 'asc' },
    });
    const all = rooms.flatMap((r) => r.beds);
    const count = (s: string) => all.filter((b) => b.status === s).length;
    return {
      summary: {
        beds: all.length, available: count('available'), occupied: count('occupied'), cleaning: count('cleaning'),
        unavailable: count('maintenance') + count('out_of_service') + count('reserved'),
        occupancyRate: all.length ? Math.round((count('occupied') / all.length) * 100) : 0,
      },
      rooms: rooms.map((r) => ({
        id: r.id, roomNo: r.roomNo, type: r.roomType, typeLabel: ROOM_FR[r.roomType], floor: r.floor,
        department: r.department?.code ?? null, dailyRate: r.dailyAct ? num(r.dailyAct.price) : null,
        beds: r.beds.map((b) => {
          const a = b.bedAssignments[0];
          return {
            id: b.id, label: b.label, status: b.status, statusLabel: BED_FR[b.status],
            occupant: a ? {
              stayId: a.stayId, stayNo: a.stay.stayNo, patientId: a.stay.patientId, name: `${a.stay.patient.lastName} ${a.stay.patient.firstName}`,
              age: ageAt(a.stay.patient.dob), sex: a.stay.patient.sex, since: a.startAt, attendingDoctor: staffName(a.stay.attendingDoctor),
            } : null,
          };
        }),
      })),
    };
  }

  /** Lit nettoyé, en réparation, hors service… (jamais un lit occupé). */
  async setBedStatus(bedId: string, dto: BedStatusDto, user: AuthUser) {
    if (!user.permissions.includes('hospital:admit') && !user.permissions.includes('hospital:transfer')) {
      throw new ForbiddenException('Seuls l\'accueil et l\'équipe soignante gèrent l\'état des lits');
    }
    const b = await this.prisma.bed.findUnique({ where: { id: bedId }, include: { bedAssignments: { where: { endAt: null } } } });
    if (!b) throw new NotFoundException('Lit introuvable');
    if (b.status === 'occupied' || b.bedAssignments.length) throw new ConflictException(`Le lit ${b.label} est occupé : faites d'abord la sortie ou le transfert du patient`);
    if (b.status === dto.status) throw new ConflictException(`Le lit ${b.label} est déjà « ${BED_FR[dto.status]} »`);
    await this.prisma.withAudit((tx) => tx.bed.update({ where: { id: bedId }, data: { status: dto.status, updatedAt: new Date() } }));
    return { id: b.id, label: b.label, status: dto.status, statusLabel: BED_FR[dto.status] };
  }

  // ------------------------------------------------------------------
  // Séjours
  // ------------------------------------------------------------------
  async request(dto: RequestStayDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    const active = await this.prisma.stay.findFirst({ where: { patientId: dto.patientId, status: { in: ['requested', 'admitted'] } } });
    if (active) {
      throw new ConflictException({ code: 'STAY_ACTIVE', stayId: active.id, message: `Ce patient a déjà un séjour en cours (${active.stayNo}, ${STAY_FR[active.status].toLowerCase()})` });
    }
    const dept = await this.prisma.department.findFirst({ where: { facilityId: staff.facilityId, code: dto.departmentCode ?? 'HOSP' } });
    if (!dept) throw new BadRequestException(`Service « ${dto.departmentCode} » inconnu`);
    let attending = staff.id;
    if (dto.attendingDoctorId) {
      const d = await this.prisma.staff.findFirst({ where: { id: dto.attendingDoctorId, isActive: true, staffType: { in: ['doctor', 'midwife'] } } });
      if (!d) throw new BadRequestException('Médecin responsable introuvable');
      attending = d.id;
    }
    if (dto.consultationId) {
      const c = await this.prisma.consultation.findUnique({ where: { id: dto.consultationId } });
      if (!c || c.patientId !== dto.patientId) throw new BadRequestException('Cette consultation ne concerne pas ce patient');
    }
    const id = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('HOS') AS no`;
      const s = await tx.stay.create({
        data: {
          stayNo: no, facilityId: staff.facilityId, patientId: dto.patientId, departmentId: dept.id, originConsultationId: dto.consultationId ?? null,
          requestedBy: staff.id, attendingDoctorId: attending, admissionType: dto.admissionType ?? 'scheduled', reason: dto.reason,
          plannedAdmissionAt: dto.plannedAdmissionAt ? new Date(dto.plannedAdmissionAt) : null,
        },
      });
      return s.id;
    });
    return this.findOne(id, user, 'Demande d\'hospitalisation');
  }

  async list(q: StaysQueryDto, user: AuthUser) {
    const rows = await this.prisma.stay.findMany({
      where: {
        status: q.status ?? { in: ['requested', 'admitted'] },
        ...(q.patientId ? { patientId: q.patientId } : {}),
        ...(q.departmentCode ? { department: { code: q.departmentCode } } : {}),
        ...(q.mine ? { attendingDoctorId: user.staffId ?? '00000000-0000-0000-0000-000000000000' } : {}),
      },
      include: {
        patient: true, attendingDoctor: true, department: true,
        bedAssignments: { where: { endAt: null }, include: { bed: { include: { room: true } } } },
        nursingNotes: { where: { notifyDoctor: true, acknowledgedAt: null }, select: { id: true } },
        medicationAdministrations: { where: { status: 'scheduled', scheduledAt: { lt: new Date(Date.now() - 60 * 60_000) } }, select: { id: true } },
      },
      orderBy: [{ status: 'asc' }, { admittedAt: 'asc' }, { requestedAt: 'asc' }],
      take: 200,
    });
    return rows.map((s) => {
      const bed = s.bedAssignments[0]?.bed;
      return {
        id: s.id, stayNo: s.stayNo, status: s.status, statusLabel: STAY_FR[s.status], admissionType: ADMISSION_FR[s.admissionType],
        patient: { id: s.patient.id, patientNo: s.patient.patientNo, name: `${s.patient.lastName} ${s.patient.firstName}`, age: ageAt(s.patient.dob), sex: s.patient.sex },
        department: s.department?.code ?? null, bed: bed ? `${bed.room.roomNo} / ${bed.label}` : null,
        attendingDoctor: staffName(s.attendingDoctor), reason: s.reason,
        requestedAt: s.requestedAt, admittedAt: s.admittedAt, dischargedAt: s.dischargedAt,
        day: s.admittedAt && s.status === 'admitted' ? days(s.admittedAt) : null,
        alertsToAcknowledge: s.nursingNotes.length, lateAdministrations: s.medicationAdministrations.length,
      };
    });
  }

  async findOne(id: string, user: AuthUser, purpose?: string) {
    const s = await this.prisma.stay.findUnique({
      where: { id },
      include: {
        patient: { include: { allergies: { where: { isActive: true } } } },
        attendingDoctor: true, requestedByStaff: true, dischargedByStaff: true, department: true,
        bedAssignments: { include: { bed: { include: { room: { include: { dailyAct: true } } } } }, orderBy: { startAt: 'asc' } },
        carePlanItems: { include: { act: true, prescribedByStaff: true }, orderBy: { createdAt: 'asc' } },
        nursingActs: { include: { act: true, nurse: true }, orderBy: { performedAt: 'desc' }, take: 30 },
        nursingNotes: { include: { author: true, acknowledgedByStaff: true }, orderBy: { createdAt: 'desc' }, take: 30 },
        vitals: { orderBy: { measuredAt: 'desc' }, take: 10 },
        prescriptions: { include: { prescriber: true, prescriptionLines: { include: { drug: true }, orderBy: { position: 'asc' } } }, orderBy: { issuedAt: 'desc' } },
        invoices: { where: { status: { not: 'cancelled' } }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!s) throw new NotFoundException('Séjour introuvable');
    await this.audit.log({ action: 'read', entity: 'stays', entityId: id, patientId: s.patientId, purpose: purpose ?? 'Suivi du séjour' });
    const today = localDate();
    const mar = await this.prisma.medicationAdministration.groupBy({
      by: ['status'], where: { stayId: id, scheduledAt: { gte: new Date(`${today}T00:00:00+03:00`), lt: new Date(`${today}T23:59:59+03:00`) } }, _count: true,
    });
    const late = await this.prisma.medicationAdministration.count({ where: { stayId: id, status: 'scheduled', scheduledAt: { lt: new Date(Date.now() - 60 * 60_000) } } });
    const cur = s.bedAssignments.find((a) => !a.endAt);
    const inv = s.invoices[0];
    return {
      id: s.id, stayNo: s.stayNo, status: s.status, statusLabel: STAY_FR[s.status],
      admissionType: s.admissionType, admissionTypeLabel: ADMISSION_FR[s.admissionType], reason: s.reason,
      department: s.department ? { code: s.department.code, name: s.department.name } : null,
      patient: {
        id: s.patient.id, patientNo: s.patient.patientNo, name: `${s.patient.lastName} ${s.patient.firstName}`, age: ageAt(s.patient.dob), sex: s.patient.sex,
        allergies: s.patient.allergies.map((a) => `${a.substance}${a.reaction ? ` (${a.reaction})` : ''}`),
      },
      requestedBy: staffName(s.requestedByStaff), attendingDoctor: staffName(s.attendingDoctor),
      requestedAt: s.requestedAt, plannedAdmissionAt: s.plannedAdmissionAt, admittedAt: s.admittedAt,
      day: s.admittedAt ? days(s.admittedAt, s.dischargedAt ?? new Date()) : null,
      bed: cur ? { bedId: cur.bedId, room: cur.bed.room.roomNo, label: cur.bed.label, type: ROOM_FR[cur.bed.room.roomType], since: cur.startAt, dailyRate: cur.bed.room.dailyAct ? num(cur.bed.room.dailyAct.price) : null } : null,
      bedHistory: s.bedAssignments.map((a) => ({ room: a.bed.room.roomNo, label: a.bed.label, from: a.startAt, to: a.endAt, reason: a.reason })),
      prescriptions: s.prescriptions.map((p) => ({
        id: p.id, prescriptionNo: p.prescriptionNo, status: p.status, issuedAt: p.issuedAt, prescriber: staffName(p.prescriber),
        lines: p.prescriptionLines.map((l) => ({ id: l.id, drug: l.drug.name, dose: l.dose, frequency: l.frequency, timesPerDay: l.timesPerDay, durationDays: l.durationDays, route: l.route, isPrn: l.isPrn })),
      })),
      administrationsToday: Object.fromEntries(mar.map((m) => [m.status, m._count])), lateAdministrations: late,
      carePlan: s.carePlanItems.map((c) => ({
        id: c.id, description: c.description, frequency: c.frequency, act: c.act?.code ?? null, status: c.status,
        startAt: c.startAt, endAt: c.endAt, prescribedBy: staffName(c.prescribedByStaff),
      })),
      nursingActs: s.nursingActs.map((a) => ({ id: a.id, description: a.description, act: a.act?.code ?? null, nurse: staffName(a.nurse), performedAt: a.performedAt, notes: a.notes })),
      notes: s.nursingNotes.map((n) => ({
        id: n.id, type: n.noteType, content: n.content, author: staffName(n.author), createdAt: n.createdAt,
        notifyDoctor: n.notifyDoctor, acknowledgedBy: staffName(n.acknowledgedByStaff), acknowledgedAt: n.acknowledgedAt,
      })),
      vitals: s.vitals.map((v) => ({
        measuredAt: v.measuredAt, temperatureC: v.temperatureC == null ? null : Number(v.temperatureC), heartRate: v.heartRate,
        systolicBp: v.systolicBp, diastolicBp: v.diastolicBp, spo2: v.spo2, respRate: v.respRate, glycemiaGL: v.glycemiaGL == null ? null : Number(v.glycemiaGL),
      })),
      bill: inv ? { invoiceId: inv.id, invoiceNo: inv.invoiceNo, status: inv.status, total: num(inv.total), patientShare: num(inv.patientShare), amountPaid: num(inv.amountPaid) } : null,
      dischargedAt: s.dischargedAt, dischargeType: s.dischargeType, dischargeTypeLabel: s.dischargeType ? DISCHARGE_FR[s.dischargeType] : null,
      dischargeSummary: s.dischargeSummary, dischargedBy: staffName(s.dischargedByStaff),
    };
  }

  /** Admission : le patient reçoit un lit, la facture du séjour est ouverte. */
  async admit(id: string, dto: AdmitDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const s = await this.prisma.stay.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    if (s.status !== 'requested') throw new ConflictException(`Séjour ${STAY_FR[s.status].toLowerCase()} : admission impossible`);
    await this.prisma.withAudit(async (tx) => {
      await this.lockFreeBed(tx, dto.bedId, staff.facilityId);
      const now = new Date();
      await tx.bedAssignment.create({ data: { stayId: id, bedId: dto.bedId, startAt: now, reason: 'Admission', assignedBy: user.id } });
      await tx.stay.update({ where: { id }, data: { status: 'admitted', admittedAt: now, admittedBy: user.id } });
      await this.bill.sync(tx, id, user.id);
    });
    return this.findOne(id, user, 'Admission');
  }

  async transfer(id: string, dto: BedTransferDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const s = await this.prisma.stay.findUnique({ where: { id }, include: { bedAssignments: { where: { endAt: null } } } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    if (s.status !== 'admitted') throw new ConflictException('Le patient n\'est pas hospitalisé');
    const cur = s.bedAssignments[0];
    if (cur?.bedId === dto.bedId) throw new BadRequestException('Le patient occupe déjà ce lit');
    await this.prisma.withAudit(async (tx) => {
      await this.lockFreeBed(tx, dto.bedId, staff.facilityId);
      const now = new Date();
      if (cur) await tx.bedAssignment.update({ where: { id: cur.id }, data: { endAt: now } });   // l'ancien lit passe « à nettoyer »
      await tx.bedAssignment.create({ data: { stayId: id, bedId: dto.bedId, startAt: now, reason: dto.reason, assignedBy: user.id } });
    });
    return this.findOne(id, user, 'Transfert de lit');
  }

  /**
   * Sortie : lettre de sortie, lit libéré (à nettoyer), soins arrêtés, prises futures
   * annulées, ordonnances du séjour closes, facture du séjour émise.
   */
  async discharge(id: string, dto: DischargeDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const s = await this.prisma.stay.findUnique({ where: { id }, include: { bedAssignments: { where: { endAt: null } }, patient: true } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    if (s.status !== 'admitted') throw new ConflictException(`Séjour ${STAY_FR[s.status].toLowerCase()} : sortie impossible`);
    const now = new Date();
    const untraced = await this.prisma.medicationAdministration.count({ where: { stayId: id, status: 'scheduled', scheduledAt: { lt: now } } });
    const unacked = await this.prisma.nursingNote.count({ where: { stayId: id, notifyDoctor: true, acknowledgedAt: null } });
    const invoiceId = await this.prisma.withAudit(async (tx) => {
      if (s.bedAssignments[0]) await tx.bedAssignment.update({ where: { id: s.bedAssignments[0].id }, data: { endAt: now } });
      await tx.stay.update({ where: { id }, data: { status: 'discharged', dischargedAt: now, dischargeType: dto.dischargeType, dischargeSummary: dto.summary, dischargedBy: staff.id } });
      await tx.carePlanItem.updateMany({ where: { stayId: id, status: 'active' }, data: { status: 'completed', endAt: now } });
      await tx.medicationAdministration.updateMany({ where: { stayId: id, status: 'scheduled', scheduledAt: { lt: now } }, data: { status: 'missed', notes: 'Non tracée avant la sortie du patient' } });
      await tx.medicationAdministration.updateMany({ where: { stayId: id, status: 'scheduled' }, data: { status: 'held', notes: 'Sortie du patient' } });
      await tx.prescription.updateMany({ where: { stayId: id, status: { in: ['active', 'partially_dispensed'] } }, data: { status: 'expired' } });
      return this.bill.sync(tx, id, user.id, true);
    });
    return {
      ...(await this.findOne(id, user, 'Sortie du patient')),
      invoice: await this.billing.findOne(invoiceId),
      warnings: [
        ...(untraced ? [`${untraced} prise(s) prévue(s) n'avaient pas été tracées : elles sont notées « oubliées »`] : []),
        ...(unacked ? [`${unacked} signalement(s) infirmier(s) n'avaient pas été pris en compte par le médecin`] : []),
      ],
    };
  }

  async cancel(id: string, dto: CancelStayDto, user: AuthUser) {
    const s = await this.prisma.stay.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    if (s.requestedBy !== user.staffId && !user.permissions.includes('hospital:admit')) throw new ForbiddenException('Seuls le demandeur et l\'accueil peuvent annuler la demande');
    if (s.status !== 'requested') throw new ConflictException(s.status === 'admitted' ? 'Le patient est déjà admis : prononcez sa sortie' : 'Cette demande est déjà close');
    await this.prisma.withAudit((tx) => tx.stay.update({ where: { id }, data: { status: 'cancelled', dischargeSummary: `Demande annulée : ${dto.reason}` } }));
    return this.findOne(id, user, 'Annulation de la demande');
  }

  /** Facture du séjour à jour (brouillon tant que le patient est hospitalisé). */
  async stayBill(id: string, user: AuthUser) {
    const s = await this.prisma.stay.findUnique({ where: { id }, include: { invoices: { where: { status: { not: 'cancelled' } }, orderBy: { createdAt: 'desc' }, take: 1 } } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    if (s.status === 'requested' || s.status === 'cancelled') throw new ConflictException('Le patient n\'a pas été admis : pas de facture de séjour');
    const invoiceId = s.status === 'admitted' ? await this.prisma.withAudit((tx) => this.bill.sync(tx, id, user.id)) : s.invoices[0]?.id;
    if (!invoiceId) throw new NotFoundException('Facture du séjour introuvable');
    const inv = await this.billing.findOne(invoiceId);
    return { ...inv, running: s.status === 'admitted', note: s.status === 'admitted' ? 'Facture provisoire : elle sera émise à la sortie' : null };
  }

  // ------------------------------------------------------------------
  private async lockFreeBed(tx: Parameters<Parameters<PrismaService['withAudit']>[0]>[0], bedId: string, facilityId: string) {
    await tx.$queryRaw`SELECT id FROM beds WHERE id = ${bedId}::uuid FOR UPDATE`;
    const b = await tx.bed.findUnique({ where: { id: bedId }, include: { room: true } });
    if (!b || b.room.facilityId !== facilityId || !b.room.isActive) throw new NotFoundException('Lit introuvable');
    if (b.status !== 'available') throw new ConflictException(`Le lit ${b.label} n'est pas libre (${BED_FR[b.status].toLowerCase()})`);
  }

  async staffOf(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s;
  }
}
