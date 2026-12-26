import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import {
  addDays, hhmmToSqlTime, isoWeekday, localDate, localDateTime, localTime, minutesOf, sqlDate, sqlTimeToHHMM, WEEKDAYS_FR,
} from '../common/time.js';
import type { AvailabilityQueryDto, CreateAbsenceDto, PractitionersQueryDto, ReplaceScheduleDto } from './dto.js';

/** Statuts de RDV qui occupent un créneau. */
export const ACTIVE_APPT = ['pending_validation', 'planned', 'confirmed', 'checked_in', 'completed'] as const;

export type SlotStatus = 'free' | 'booked' | 'absence' | 'past';

@Injectable()
export class PractitionersService {
  constructor(private readonly prisma: PrismaService) {}

  /** Médecins et sages-femmes actifs (pour choisir à qui donner un RDV). */
  async list(q: PractitionersQueryDto) {
    const rows = await this.prisma.staff.findMany({
      where: {
        isActive: true, deletedAt: null, staffType: { in: ['doctor', 'midwife'] },
        ...(q.specialty ? { specialty: { code: q.specialty.toUpperCase() } } : {}),
        ...(q.q ? { OR: [{ lastName: { contains: q.q, mode: 'insensitive' } }, { firstName: { contains: q.q, mode: 'insensitive' } }] } : {}),
      },
      include: { specialty: true, department: true, staffSchedules: { where: { OR: [{ validTo: null }, { validTo: { gte: sqlDate(localDate()) } }] } } },
      orderBy: { lastName: 'asc' },
    });
    return rows.map((s) => ({
      id: s.id,
      name: `${s.title ?? ''} ${s.lastName} ${s.firstName}`.trim(),
      lastName: s.lastName,
      firstName: s.firstName,
      specialty: s.specialty && { code: s.specialty.code, name: s.specialty.name },
      department: s.department?.name ?? null,
      workingDays: [...new Set(s.staffSchedules.map((b) => b.weekday))].sort().map((d) => WEEKDAYS_FR[d]),
    }));
  }

  // ------------------------------------------------------------------
  // Horaires hebdomadaires
  // ------------------------------------------------------------------
  async getSchedule(staffId: string) {
    const staff = await this.getPractitioner(staffId);
    const today = sqlDate(localDate());
    const blocks = await this.prisma.staffSchedule.findMany({
      where: { staffId, OR: [{ validTo: null }, { validTo: { gte: today } }] },
      orderBy: [{ validFrom: 'asc' }, { weekday: 'asc' }, { startTime: 'asc' }],
    });
    return {
      practitioner: { id: staff.id, name: `${staff.title ?? ''} ${staff.lastName} ${staff.firstName}`.trim() },
      blocks: blocks.map((b) => ({
        id: b.id, weekday: b.weekday, day: WEEKDAYS_FR[b.weekday], startTime: sqlTimeToHHMM(b.startTime),
        endTime: sqlTimeToHHMM(b.endTime), slotMinutes: b.slotMinutes, maxOverbook: b.maxOverbook,
        validFrom: b.validFrom.toISOString().slice(0, 10), validTo: b.validTo?.toISOString().slice(0, 10) ?? null,
      })),
    };
  }

  /** Remplace les horaires à partir d'une date (les anciens sont clôturés la veille, l'historique est gardé). */
  async replaceSchedule(staffId: string, dto: ReplaceScheduleDto, user: AuthUser) {
    const staff = await this.getPractitioner(staffId);
    this.assertCanManage(staff.id, user);
    const from = dto.validFrom ?? localDate();
    if (from < localDate()) throw new BadRequestException('La date d\'entrée en vigueur ne peut pas être dans le passé');

    for (const b of dto.blocks) {
      if (minutesOf(b.endTime) <= minutesOf(b.startTime)) {
        throw new BadRequestException(`${WEEKDAYS_FR[b.weekday]} : l'heure de fin doit être après l'heure de début`);
      }
      if (minutesOf(b.endTime) - minutesOf(b.startTime) < b.slotMinutes) {
        throw new BadRequestException(`${WEEKDAYS_FR[b.weekday]} ${b.startTime}-${b.endTime} : plage plus courte qu'un rendez-vous`);
      }
    }
    for (let i = 0; i < dto.blocks.length; i++) {
      for (let j = i + 1; j < dto.blocks.length; j++) {
        const a = dto.blocks[i], c = dto.blocks[j];
        if (a.weekday === c.weekday && minutesOf(a.startTime) < minutesOf(c.endTime) && minutesOf(c.startTime) < minutesOf(a.endTime)) {
          throw new BadRequestException(`${WEEKDAYS_FR[a.weekday]} : les plages ${a.startTime}-${a.endTime} et ${c.startTime}-${c.endTime} se chevauchent`);
        }
      }
    }

    await this.prisma.withAudit(async (tx) => {
      const dayBefore = sqlDate(addDays(from, -1));
      // Plages futures non encore commencées : supprimées ; plages en cours : clôturées la veille
      await tx.staffSchedule.deleteMany({ where: { staffId, validFrom: { gte: sqlDate(from) } } });
      await tx.staffSchedule.updateMany({
        where: { staffId, validFrom: { lt: sqlDate(from) }, OR: [{ validTo: null }, { validTo: { gte: sqlDate(from) } }] },
        data: { validTo: dayBefore },
      });
      await tx.staffSchedule.createMany({
        data: dto.blocks.map((b) => ({
          staffId, facilityId: staff.facilityId, weekday: b.weekday, startTime: hhmmToSqlTime(b.startTime),
          endTime: hhmmToSqlTime(b.endTime), slotMinutes: b.slotMinutes, maxOverbook: b.maxOverbook ?? 0, validFrom: sqlDate(from),
        })),
      });
    });
    return this.getSchedule(staffId);
  }

  // ------------------------------------------------------------------
  // Absences
  // ------------------------------------------------------------------
  async listAbsences(staffId: string) {
    await this.getPractitioner(staffId);
    const rows = await this.prisma.staffAbsence.findMany({
      where: { staffId, endsAt: { gte: new Date() } }, orderBy: { startsAt: 'asc' },
    });
    return rows.map((a) => this.mapAbsence(a));
  }

  async addAbsence(staffId: string, dto: CreateAbsenceDto, user: AuthUser) {
    const staff = await this.getPractitioner(staffId);
    this.assertCanManage(staff.id, user);
    const startsAt = localDateTime(dto.startsAt.slice(0, 10), dto.startsAt.slice(11));
    const endsAt = localDateTime(dto.endsAt.slice(0, 10), dto.endsAt.slice(11));
    if (endsAt <= startsAt) throw new BadRequestException('La fin de l\'absence doit être après son début');

    const absence = await this.prisma.withAudit((tx) =>
      tx.staffAbsence.create({ data: { staffId, startsAt, endsAt, reason: dto.reason, createdBy: user.id } }),
    );
    // RDV déjà pris pendant l'absence : à reporter par l'accueil
    const conflicts = await this.prisma.appointment.findMany({
      where: { staffId, status: { in: [...ACTIVE_APPT] }, slotStart: { lt: endsAt }, slotEnd: { gt: startsAt } },
      include: { patient: true }, orderBy: { slotStart: 'asc' },
    });
    return {
      ...this.mapAbsence(absence),
      appointmentsToReschedule: conflicts.map((a) => ({
        id: a.id, date: localDate(a.slotStart), time: localTime(a.slotStart),
        patient: `${a.patient.lastName} ${a.patient.firstName}`, phone: a.patient.phone, status: a.status,
      })),
    };
  }

  async removeAbsence(staffId: string, absenceId: string, user: AuthUser) {
    this.assertCanManage(staffId, user);
    const a = await this.prisma.staffAbsence.findFirst({ where: { id: absenceId, staffId } });
    if (!a) throw new NotFoundException('Absence introuvable');
    await this.prisma.withAudit((tx) => tx.staffAbsence.delete({ where: { id: absenceId } }));
  }

  // ------------------------------------------------------------------
  // Créneaux (disponibilités)
  // ------------------------------------------------------------------
  async availability(staffId: string, q: AvailabilityQueryDto) {
    const staff = await this.getPractitioner(staffId);
    const from = q.from ?? localDate();
    const to = addDays(from, q.days - 1);
    const rangeStart = localDateTime(from, '00:00');
    const rangeEnd = localDateTime(addDays(to, 1), '00:00');

    const [blocks, absences, appts] = await Promise.all([
      this.prisma.staffSchedule.findMany({
        where: { staffId, validFrom: { lte: sqlDate(to) }, OR: [{ validTo: null }, { validTo: { gte: sqlDate(from) } }] },
      }),
      this.prisma.staffAbsence.findMany({ where: { staffId, startsAt: { lt: rangeEnd }, endsAt: { gt: rangeStart } } }),
      this.prisma.appointment.findMany({
        where: { staffId, isOverbooked: false, status: { in: [...ACTIVE_APPT] }, slotStart: { lt: rangeEnd }, slotEnd: { gt: rangeStart } },
        select: { slotStart: true, slotEnd: true },
      }),
    ]);

    const now = new Date();
    const days = [];
    for (let i = 0; i < q.days; i++) {
      const date = addDays(from, i);
      const wd = isoWeekday(date);
      const dayBlocks = blocks
        .filter((b) => b.weekday === wd && b.validFrom.toISOString().slice(0, 10) <= date && (!b.validTo || b.validTo.toISOString().slice(0, 10) >= date))
        .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
      const slots: { start: string; end: string; startsAt: string; status: SlotStatus }[] = [];
      for (const b of dayBlocks) {
        const end = minutesOf(sqlTimeToHHMM(b.endTime));
        for (let m = minutesOf(sqlTimeToHHMM(b.startTime)); m + b.slotMinutes <= end; m += b.slotMinutes) {
          const hh = (x: number) => `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
          const s = localDateTime(date, hh(m));
          const e = localDateTime(date, hh(m + b.slotMinutes));
          const status: SlotStatus =
            s < now ? 'past'
            : absences.some((a) => a.startsAt < e && a.endsAt > s) ? 'absence'
            : appts.some((a) => a.slotStart < e && a.slotEnd > s) ? 'booked'
            : 'free';
          if (q.all || status === 'free') slots.push({ start: hh(m), end: hh(m + b.slotMinutes), startsAt: s.toISOString(), status });
        }
      }
      if (dayBlocks.length) days.push({ date, day: WEEKDAYS_FR[wd], freeSlots: slots.filter((s) => s.status === 'free').length, slots });
    }
    return {
      practitioner: { id: staff.id, name: `${staff.title ?? ''} ${staff.lastName} ${staff.firstName}`.trim() },
      from, to, days,
    };
  }

  /**
   * Vérifie qu'un créneau est dans les horaires du praticien et hors absence.
   * Renvoie la plage d'horaires correspondante (durée, surbooking toléré).
   */
  async checkSlot(staffId: string, start: Date, end: Date) {
    const date = localDate(start);
    if (localDate(new Date(end.getTime() - 1)) !== date) throw new BadRequestException('Un rendez-vous doit commencer et finir le même jour');
    const block = await this.prisma.staffSchedule.findFirst({
      where: {
        staffId, weekday: isoWeekday(date), validFrom: { lte: sqlDate(date) },
        OR: [{ validTo: null }, { validTo: { gte: sqlDate(date) } }],
        startTime: { lte: hhmmToSqlTime(localTime(start)) },
        endTime: { gte: hhmmToSqlTime(localTime(end) === '00:00' ? '23:59' : localTime(end)) },
      },
    });
    if (!block) {
      throw new BadRequestException(`Ce créneau (${WEEKDAYS_FR[isoWeekday(date)]} ${localTime(start)}-${localTime(end)}) est en dehors des horaires de consultation du praticien`);
    }
    const absence = await this.prisma.staffAbsence.findFirst({ where: { staffId, startsAt: { lt: end }, endsAt: { gt: start } } });
    if (absence) throw new BadRequestException(`Le praticien est absent à ce moment-là${absence.reason ? ` (${absence.reason})` : ''}`);
    return block;
  }

  async getPractitioner(staffId: string) {
    const s = await this.prisma.staff.findFirst({ where: { id: staffId, deletedAt: null, staffType: { in: ['doctor', 'midwife'] } } });
    if (!s) throw new NotFoundException('Praticien introuvable');
    return s;
  }

  /** Un médecin ne gère que son propre agenda ; l'administrateur et l'accueil gèrent tous les agendas. */
  private assertCanManage(staffId: string, user: AuthUser) {
    if (user.roles.some((r) => ['SYSADMIN', 'RECEPTIONIST', 'DIRECTOR'].includes(r))) return;
    if (user.staffId !== staffId) throw new ForbiddenException('Vous ne pouvez modifier que votre propre agenda');
  }

  private mapAbsence(a: { id: string; startsAt: Date; endsAt: Date; reason: string | null }) {
    return {
      id: a.id, startsAt: a.startsAt, endsAt: a.endsAt, reason: a.reason,
      from: `${localDate(a.startsAt)} ${localTime(a.startsAt)}`, to: `${localDate(a.endsAt)} ${localTime(a.endsAt)}`,
    };
  }
}
