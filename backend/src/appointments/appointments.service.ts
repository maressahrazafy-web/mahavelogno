import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { PractitionersService, ACTIVE_APPT } from '../practitioners/practitioners.service.js';
import { QueueService } from '../queue/queue.service.js';
import { ageAt, paginate } from '../common/pagination.js';
import { addDays, formatFr, localDate, localDateTime, localTime, sqlDate } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import type {
  AppointmentsQueryDto, CancelAppointmentDto, CheckInDto, CreateAppointmentDto, CreateWaitlistDto, RescheduleDto,
} from './dto.js';

export const STATUS_FR: Record<string, string> = {
  pending_validation: 'À valider', planned: 'Planifié', confirmed: 'Confirmé', checked_in: 'Patient arrivé',
  completed: 'Honoré', cancelled: 'Annulé', rescheduled: 'Reporté', no_show: 'Non honoré',
};
const CHANNEL_FR: Record<string, string> = {
  phone: 'Téléphone', walk_in: 'Sur place', web: 'Site web', mobile: 'Application', sms: 'SMS', email: 'E-mail', whatsapp: 'WhatsApp',
};

const apptInclude = {
  patient: { include: { patientContacts: true, patientConsents: { orderBy: { collectedAt: 'desc' } } } },
  staff: { include: { specialty: true } },
  queueTickets: { orderBy: { arrivedAt: 'desc' }, take: 1 },
} satisfies Prisma.AppointmentInclude;
type ApptRow = Prisma.AppointmentGetPayload<{ include: typeof apptInclude }>;

@Injectable()
export class AppointmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly practitioners: PractitionersService,
    private readonly queue: QueueService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------------
  // Prise de rendez-vous
  // ------------------------------------------------------------------
  async create(dto: CreateAppointmentDto, user: AuthUser) {
    const staff = await this.practitioners.getPractitioner(dto.staffId);
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, deletedAt: null, mergedIntoId: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    if (patient.isDeceased) throw new BadRequestException('Ce patient est enregistré comme décédé');

    const { start, end, block } = await this.resolveSlot(dto.staffId, dto.date, dto.time, dto.durationMinutes);
    await this.assertPatientFree(dto.patientId, start, end);
    const overbooked = await this.checkCapacity(dto.staffId, start, end, block.maxOverbook, !!dto.overbook);

    const id = await this.prisma.withAudit(async (tx) => {
      const a = await tx.appointment.create({
        data: {
          facilityId: staff.facilityId, patientId: dto.patientId, staffId: dto.staffId, specialtyId: staff.specialtyId,
          slotStart: start, slotEnd: end, status: 'planned', channel: dto.channel, reason: dto.reason,
          isUrgent: dto.isUrgent ?? false, isOverbooked: overbooked, createdBy: user.id,
        },
        include: apptInclude,
      });
      if (dto.sendSms !== false) await this.notifications.queueAppointmentSms(tx, a);
      return a.id;
    });
    return this.findOne(id);
  }

  // ------------------------------------------------------------------
  // Consultation des rendez-vous
  // ------------------------------------------------------------------
  async list(q: AppointmentsQueryDto) {
    const from = q.date ?? q.from;
    const to = q.date ?? q.to;
    const where: Prisma.AppointmentWhereInput = {
      ...(q.staffId ? { staffId: q.staffId } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.status ? { status: q.status } : {}),
      slotStart: {
        ...(from ? { gte: localDateTime(from, '00:00') } : {}),
        ...(to ? { lt: localDateTime(addDays(to, 1), '00:00') } : {}),
      },
    };
    const [rows, total] = await Promise.all([
      this.prisma.appointment.findMany({
        where, include: apptInclude, orderBy: [{ slotStart: 'asc' }],
        skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      }),
      this.prisma.appointment.count({ where }),
    ]);
    return paginate(rows.map((a) => this.map(a)), total, q);
  }

  async findOne(id: string) {
    const a = await this.prisma.appointment.findUnique({ where: { id }, include: apptInclude });
    if (!a) throw new NotFoundException('Rendez-vous introuvable');
    const sms = await this.prisma.notification.findMany({
      where: { relatedType: 'appointment', relatedId: id }, orderBy: { scheduledAt: 'asc' },
      select: { templateCode: true, status: true, scheduledAt: true, recipient: true },
    });
    return {
      ...this.map(a),
      sms: sms.map((n) => ({ type: n.templateCode, status: n.status, scheduledAt: n.scheduledAt, recipient: n.recipient })),
    };
  }

  // ------------------------------------------------------------------
  // Cycle de vie
  // ------------------------------------------------------------------
  /** Demande reçue par SMS / WhatsApp / application : l'accueil la valide. */
  async validate(id: string, user: AuthUser) {
    await this.transition(id, ['pending_validation'], async (tx, a) => {
      const updated = await tx.appointment.update({
        where: { id }, data: { status: 'planned', validatedBy: user.id, validatedAt: new Date() }, include: apptInclude,
      });
      await this.notifications.queueAppointmentSms(tx, updated);
      return a;
    });
    return this.findOne(id);
  }

  /** Le patient a confirmé sa venue (appel, réponse au SMS). */
  async confirm(id: string) {
    await this.transition(id, ['planned'], (tx) => tx.appointment.update({ where: { id }, data: { status: 'confirmed' } }));
    return this.findOne(id);
  }

  async cancel(id: string, dto: CancelAppointmentDto) {
    const freed: { staffId?: string; specialtyId?: string | null; date?: string } = {};
    await this.transition(id, ['pending_validation', 'planned', 'confirmed'], async (tx, a) => {
      await tx.appointment.update({ where: { id }, data: { status: 'cancelled', cancelledAt: new Date(), cancelReason: dto.reason } });
      await this.notifications.cancelForAppointment(tx, id);
      Object.assign(freed, { staffId: a.staffId, specialtyId: a.specialtyId, date: localDate(a.slotStart) });
    });
    const suggestions = freed.staffId
      ? await this.waitlistMatches({ staffId: freed.staffId, specialtyId: freed.specialtyId ?? null, date: freed.date! })
      : [];
    return { ...(await this.findOne(id)), waitlistSuggestions: suggestions };
  }

  /** Report : un nouveau RDV est créé, l'ancien passe à « reporté » et reste dans l'historique. */
  async reschedule(id: string, dto: RescheduleDto, user: AuthUser) {
    const old = await this.prisma.appointment.findUnique({ where: { id } });
    if (!old) throw new NotFoundException('Rendez-vous introuvable');
    if (!['pending_validation', 'planned', 'confirmed'].includes(old.status)) {
      throw new ConflictException(`Ce rendez-vous est « ${STATUS_FR[old.status]} » : il ne peut plus être reporté`);
    }
    const staffId = dto.staffId ?? old.staffId;
    const staff = await this.practitioners.getPractitioner(staffId);
    const duration = staffId === old.staffId ? Math.round((old.slotEnd.getTime() - old.slotStart.getTime()) / 60_000) : undefined;
    const { start, end } = await this.resolveSlot(staffId, dto.date, dto.time, duration);
    await this.assertPatientFree(old.patientId, start, end, id);

    const newId = await this.prisma.withAudit(async (tx) => {
      await tx.appointment.update({ where: { id }, data: { status: 'rescheduled', cancelReason: dto.reason ?? 'Report' } });
      await this.notifications.cancelForAppointment(tx, id);
      const a = await tx.appointment.create({
        data: {
          facilityId: staff.facilityId, patientId: old.patientId, staffId, specialtyId: staff.specialtyId, slotStart: start, slotEnd: end,
          status: 'planned', channel: old.channel, reason: old.reason, isUrgent: old.isUrgent, rescheduledFromId: id, createdBy: user.id,
        },
        include: apptInclude,
      });
      await this.notifications.queueAppointmentSms(tx, a);
      return a.id;
    });
    return this.findOne(newId);
  }

  /** Arrivée du patient : le RDV passe à « arrivé » et un ticket de file d'attente est créé. */
  async checkIn(id: string, dto: CheckInDto, user: AuthUser) {
    const a = await this.prisma.appointment.findUnique({ where: { id } });
    if (!a) throw new NotFoundException('Rendez-vous introuvable');
    if (localDate(a.slotStart) !== localDate()) {
      throw new BadRequestException(`Ce rendez-vous est prévu le ${formatFr(a.slotStart)}, pas aujourd'hui`);
    }
    let ticketId = '';
    await this.transition(id, ['planned', 'confirmed'], async (tx) => {
      await tx.appointment.update({ where: { id }, data: { status: 'checked_in' } });
      const t = await this.queue.createInTx(tx, {
        patientId: a.patientId, staffId: a.staffId, appointmentId: a.id, reason: a.reason ?? undefined,
        priority: dto.priority ?? (a.isUrgent ? 'urgent' : undefined), triageLevel: dto.triageLevel, createdBy: user.id,
      });
      ticketId = t.id;
    });
    return { appointment: await this.findOne(id), ticket: await this.queue.findOne(ticketId) };
  }

  /** Patient non venu (après l'heure du RDV). */
  async noShow(id: string) {
    await this.transition(id, ['planned', 'confirmed'], async (tx, a) => {
      if (a.slotStart > new Date()) throw new BadRequestException('L\'heure du rendez-vous n\'est pas encore passée');
      await tx.appointment.update({ where: { id }, data: { status: 'no_show' } });
      await this.notifications.cancelForAppointment(tx, id);
    });
    return this.findOne(id);
  }

  // ------------------------------------------------------------------
  // Liste d'attente (aucun créneau ne convient au patient)
  // ------------------------------------------------------------------
  async listWaitlist() {
    const rows = await this.prisma.appointmentWaitlist.findMany({
      where: { status: 'waiting' }, include: { patient: true, staff: true, specialty: true }, orderBy: { createdAt: 'asc' },
    });
    return rows.map((w) => this.mapWaitlist(w));
  }

  async addWaitlist(dto: CreateWaitlistDto) {
    if (!dto.staffId && !dto.specialty) throw new BadRequestException('Indiquez un praticien (staffId) ou une spécialité');
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    const specialty = dto.specialty ? await this.prisma.specialty.findFirst({ where: { code: dto.specialty.toUpperCase() } }) : null;
    if (dto.specialty && !specialty) throw new NotFoundException(`Spécialité « ${dto.specialty} » introuvable`);
    const staff = dto.staffId ? await this.practitioners.getPractitioner(dto.staffId) : null;
    const facilityId = staff?.facilityId ?? (await this.prisma.facility.findFirstOrThrow({ where: { isActive: true } })).id;
    const w = await this.prisma.withAudit((tx) =>
      tx.appointmentWaitlist.create({
        data: {
          facilityId, patientId: dto.patientId, staffId: dto.staffId, specialtyId: specialty?.id ?? staff?.specialtyId,
          preferredFrom: dto.preferredFrom ? sqlDate(dto.preferredFrom) : null, preferredTo: dto.preferredTo ? sqlDate(dto.preferredTo) : null,
          reason: dto.reason,
        },
        include: { patient: true, staff: true, specialty: true },
      }),
    );
    return this.mapWaitlist(w);
  }

  async closeWaitlist(id: string, status: 'booked' | 'cancelled') {
    const w = await this.prisma.appointmentWaitlist.findUnique({ where: { id } });
    if (!w) throw new NotFoundException('Demande introuvable');
    if (w.status !== 'waiting' && w.status !== 'offered') throw new ConflictException('Cette demande est déjà clôturée');
    await this.prisma.withAudit((tx) => tx.appointmentWaitlist.update({ where: { id }, data: { status } }));
  }

  // ------------------------------------------------------------------
  // Règles de prise de RDV
  // ------------------------------------------------------------------
  private async resolveSlot(staffId: string, date: string, time: string, duration?: number) {
    const start = localDateTime(date, time);
    if (start.getTime() < Date.now() - 5 * 60_000) throw new BadRequestException('Ce créneau est déjà passé');
    // Durée : celle de l'agenda, vérifiée d'abord sur un créneau minimal
    const probe = await this.practitioners.checkSlot(staffId, start, new Date(start.getTime() + 5 * 60_000));
    const end = new Date(start.getTime() + (duration ?? probe.slotMinutes) * 60_000);
    const block = await this.practitioners.checkSlot(staffId, start, end);
    return { start, end, block };
  }

  /** Surbooking : seulement si demandé, et dans la limite fixée dans l'agenda. */
  private async checkCapacity(staffId: string, start: Date, end: Date, maxOverbook: number, overbook: boolean): Promise<boolean> {
    const overlapping = await this.prisma.appointment.findMany({
      where: { staffId, status: { in: [...ACTIVE_APPT] }, slotStart: { lt: end }, slotEnd: { gt: start } },
      include: { patient: true },
    });
    const regular = overlapping.filter((a) => !a.isOverbooked);
    if (regular.length === 0) return false;
    if (!overbook) {
      const r = regular[0];
      throw new ConflictException(
        `Créneau déjà pris (${localTime(r.slotStart)}-${localTime(r.slotEnd)}, ${r.patient.lastName} ${r.patient.firstName}). ` +
        `Choisissez un créneau libre, ou envoyez "overbook": true pour un surbooking.`,
      );
    }
    if (overlapping.length - regular.length >= maxOverbook) {
      throw new ConflictException(`Surbooking impossible : la limite de ${maxOverbook} rendez-vous supplémentaire(s) est atteinte sur ce créneau`);
    }
    return true;
  }

  private async assertPatientFree(patientId: string, start: Date, end: Date, exceptId?: string) {
    const other = await this.prisma.appointment.findFirst({
      where: {
        patientId, status: { in: [...ACTIVE_APPT] }, slotStart: { lt: end }, slotEnd: { gt: start },
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
      include: { staff: true },
    });
    if (other) {
      throw new ConflictException(`Ce patient a déjà un rendez-vous à ce moment-là (${formatFr(other.slotStart)} avec ${other.staff.title ?? 'Dr'} ${other.staff.lastName})`);
    }
  }

  private async transition(
    id: string,
    allowed: string[],
    fn: (tx: Tx, a: { staffId: string; specialtyId: string | null; slotStart: Date; status: string }) => Promise<unknown>,
  ) {
    await this.prisma.withAudit(async (tx) => {
      const a = await tx.appointment.findUnique({ where: { id } });
      if (!a) throw new NotFoundException('Rendez-vous introuvable');
      if (!allowed.includes(a.status)) {
        throw new ConflictException(`Action impossible : ce rendez-vous est « ${STATUS_FR[a.status]} »`);
      }
      await fn(tx, a);
    });
  }

  private async waitlistMatches(freed: { staffId: string; specialtyId: string | null; date: string }) {
    const rows = await this.prisma.appointmentWaitlist.findMany({
      where: {
        status: 'waiting',
        OR: [{ staffId: freed.staffId }, ...(freed.specialtyId ? [{ staffId: null, specialtyId: freed.specialtyId }] : [])],
        AND: [
          { OR: [{ preferredFrom: null }, { preferredFrom: { lte: sqlDate(freed.date) } }] },
          { OR: [{ preferredTo: null }, { preferredTo: { gte: sqlDate(freed.date) } }] },
        ],
      },
      include: { patient: true, staff: true, specialty: true }, orderBy: { createdAt: 'asc' }, take: 5,
    });
    return rows.map((w) => this.mapWaitlist(w));
  }

  private map(a: ApptRow) {
    const ticket = a.queueTickets[0];
    return {
      id: a.id,
      date: localDate(a.slotStart),
      start: localTime(a.slotStart),
      end: localTime(a.slotEnd),
      slotStart: a.slotStart,
      slotEnd: a.slotEnd,
      status: a.status,
      statusLabel: STATUS_FR[a.status],
      channel: a.channel,
      channelLabel: CHANNEL_FR[a.channel],
      reason: a.reason,
      isUrgent: a.isUrgent,
      isOverbooked: a.isOverbooked,
      patient: {
        id: a.patient.id, patientNo: a.patient.patientNo, name: `${a.patient.lastName} ${a.patient.firstName}`,
        age: ageAt(a.patient.dob), phone: a.patient.phone,
      },
      practitioner: { id: a.staff.id, name: `${a.staff.title ?? 'Dr'} ${a.staff.lastName} ${a.staff.firstName}`, specialty: a.staff.specialty?.name ?? null },
      ticket: ticket ? { id: ticket.id, ticketNo: ticket.ticketNo, status: ticket.status } : null,
      rescheduledFromId: a.rescheduledFromId,
      cancelReason: a.cancelReason,
      createdAt: a.createdAt,
    };
  }

  private mapWaitlist(w: {
    id: string; status: string; reason: string | null; preferredFrom: Date | null; preferredTo: Date | null; createdAt: Date;
    patient: { id: string; patientNo: string; lastName: string; firstName: string; phone: string | null };
    staff: { title: string | null; lastName: string } | null; specialty: { name: string } | null;
  }) {
    return {
      id: w.id, status: w.status, reason: w.reason, createdAt: w.createdAt,
      patient: { id: w.patient.id, patientNo: w.patient.patientNo, name: `${w.patient.lastName} ${w.patient.firstName}`, phone: w.patient.phone },
      practitioner: w.staff ? `${w.staff.title ?? 'Dr'} ${w.staff.lastName}` : null,
      specialty: w.specialty?.name ?? null,
      preferredFrom: w.preferredFrom?.toISOString().slice(0, 10) ?? null,
      preferredTo: w.preferredTo?.toISOString().slice(0, 10) ?? null,
    };
  }
}
