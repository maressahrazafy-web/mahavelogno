import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { ageAt } from '../common/pagination.js';
import { localDate, localTime, sqlDate } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { CallNextDto, ChangePriorityDto, CreateTicketDto, Priority, QueueQueryDto, TransferDto } from './dto.js';

const ACTIVE = ['waiting', 'called', 'in_consultation'] as const;
/** Lettre du ticket selon la spécialité (affichée en salle d'attente). */
const PREFIX: Record<string, string> = { MG: 'A', PED: 'P', GYN: 'G', CARD: 'C' };
const PRIORITY_LABEL: Record<Priority, string> = { normal: 'Normale', priority: 'Prioritaire', urgent: 'Urgente', emergency: 'Urgence vitale' };

const ticketInclude = {
  patient: true,
  staff: { include: { specialty: true } },
  department: true,
} satisfies Prisma.QueueTicketInclude;
type TicketRow = Prisma.QueueTicketGetPayload<{ include: typeof ticketInclude }>;

@Injectable()
export class QueueService {
  constructor(private readonly prisma: PrismaService) {}

  // ------------------------------------------------------------------
  // Création d'un ticket (arrivée du patient)
  // ------------------------------------------------------------------
  async create(dto: CreateTicketDto, user: AuthUser) {
    const ticket = await this.prisma.withAudit((tx) => this.createInTx(tx, { ...dto, createdBy: user.id }));
    return this.findOne(ticket.id);
  }

  /** Utilisé aussi par l'arrivée d'un patient sur rendez-vous (même transaction). */
  async createInTx(tx: Tx, d: CreateTicketDto & { appointmentId?: string; createdBy: string }) {
    const patient = await tx.patient.findFirst({ where: { id: d.patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    if (!d.staffId && !d.departmentCode) throw new BadRequestException('Indiquez un médecin (staffId) ou un service (departmentCode)');

    let staff = null;
    let facilityId: string;
    let departmentId: string | null = null;
    if (d.staffId) {
      staff = await tx.staff.findFirst({ where: { id: d.staffId, isActive: true, staffType: { in: ['doctor', 'midwife'] } }, include: { specialty: true } });
      if (!staff) throw new NotFoundException('Praticien introuvable');
      facilityId = staff.facilityId;
      departmentId = staff.departmentId;
    } else {
      const dept = await tx.department.findFirst({ where: { code: d.departmentCode!.toUpperCase(), isActive: true } });
      if (!dept) throw new NotFoundException(`Service « ${d.departmentCode} » introuvable`);
      facilityId = dept.facilityId;
      departmentId = dept.id;
    }

    const today = localDate();
    const existing = await tx.queueTicket.findFirst({
      where: { facilityId, queueDate: sqlDate(today), patientId: d.patientId, status: { in: [...ACTIVE] } },
    });
    if (existing) throw new ConflictException(`Ce patient a déjà le ticket ${existing.ticketNo} en cours aujourd'hui`);

    const priority = d.priority ?? (ageAt(patient.dob) < 5 || ageAt(patient.dob) >= 70 ? 'priority' : 'normal');
    const prefix = priority === 'emergency' ? 'U' : PREFIX[staff?.specialty?.code ?? d.departmentCode?.toUpperCase() ?? ''] ?? 'A';

    // Numérotation sans doublon : verrou par site, jour et lettre pendant la transaction
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${facilityId}|${today}|${prefix}`}))`;
    const [{ n }] = await tx.$queryRaw<{ n: number }[]>`
      SELECT COALESCE(MAX(split_part(ticket_no, '-', 2)::int), 0)::int + 1 AS n
        FROM queue_tickets
       WHERE facility_id = ${facilityId}::uuid AND queue_date = ${today}::date AND ticket_no LIKE ${`${prefix}-%`}`;

    return tx.queueTicket.create({
      data: {
        facilityId, queueDate: sqlDate(today), ticketNo: `${prefix}-${String(n).padStart(3, '0')}`,
        patientId: d.patientId, appointmentId: d.appointmentId, staffId: staff?.id, departmentId,
        priority, triageLevel: d.triageLevel, reason: d.reason, createdBy: d.createdBy,
      },
    });
  }

  // ------------------------------------------------------------------
  // Liste (ordre d'appel : urgence d'abord, puis heure d'arrivée)
  // ------------------------------------------------------------------
  async list(q: QueueQueryDto) {
    const date = q.date ?? localDate();
    const rows = await this.prisma.queueTicket.findMany({
      where: {
        queueDate: sqlDate(date),
        ...(q.staffId ? { staffId: q.staffId } : {}),
        ...(q.view === 'all' ? {} : { status: { in: [...ACTIVE] } }),
      },
      include: ticketInclude,
      orderBy: [{ priority: 'desc' }, { arrivedAt: 'asc' }],
    });
    // Ceux en consultation et appelés d'abord, puis la file d'attente dans l'ordre d'appel
    const order = { in_consultation: 0, called: 1, waiting: 2 } as Record<string, number>;
    const sorted = [...rows].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));
    let pos = 0;
    return {
      date,
      counts: {
        waiting: rows.filter((r) => r.status === 'waiting').length,
        called: rows.filter((r) => r.status === 'called').length,
        inConsultation: rows.filter((r) => r.status === 'in_consultation').length,
      },
      tickets: sorted.map((t) => ({ ...this.map(t), position: t.status === 'waiting' ? ++pos : null })),
    };
  }

  async findOne(id: string) {
    const t = await this.prisma.queueTicket.findUnique({ where: { id }, include: ticketInclude });
    if (!t) throw new NotFoundException('Ticket introuvable');
    return this.map(t);
  }

  // ------------------------------------------------------------------
  // Appel du patient suivant
  // ------------------------------------------------------------------
  async callNext(dto: CallNextDto, user: AuthUser) {
    const staffId = dto.staffId ?? user.staffId;
    if (!staffId) throw new BadRequestException('Indiquez le praticien qui appelle (staffId)');
    const staff = await this.prisma.staff.findFirst({ where: { id: staffId, staffType: { in: ['doctor', 'midwife'] } } });
    if (!staff) throw new NotFoundException('Praticien introuvable');

    const id = await this.prisma.withAudit(async (tx) => {
      // SKIP LOCKED : deux médecins qui appellent en même temps n'obtiennent jamais le même patient
      const rows = await tx.$queryRaw<{ id: string }[]>`
        UPDATE queue_tickets t
           SET status = 'called', called_at = now(), call_count = t.call_count + 1, staff_id = ${staffId}::uuid
         WHERE t.id = (
               SELECT id FROM queue_tickets
                WHERE queue_date = ${localDate()}::date AND status = 'waiting'
                  AND (staff_id = ${staffId}::uuid
                       OR (staff_id IS NULL AND department_id IS NOT DISTINCT FROM ${staff.departmentId}::uuid))
                ORDER BY priority DESC, arrived_at
                LIMIT 1
                FOR UPDATE SKIP LOCKED)
        RETURNING t.id`;
      return rows[0]?.id ?? null;
    });
    if (!id) return { called: null, message: 'Aucun patient en attente' };
    return { called: await this.findOne(id), message: null };
  }

  // ------------------------------------------------------------------
  // Changements d'état
  // ------------------------------------------------------------------
  async recall(id: string) {
    await this.transition(id, ['called'], (tx) =>
      tx.queueTicket.update({ where: { id }, data: { calledAt: new Date(), callCount: { increment: 1 } } }));
    return this.findOne(id);
  }

  async start(id: string) {
    await this.transition(id, ['waiting', 'called'], async (tx, t) => {
      await tx.queueTicket.update({ where: { id }, data: { status: 'in_consultation', startedAt: new Date(), calledAt: t.calledAt ?? new Date() } });
    });
    return this.findOne(id);
  }

  async finish(id: string) {
    await this.transition(id, ['in_consultation'], async (tx, t) => {
      await tx.queueTicket.update({ where: { id }, data: { status: 'done', endedAt: new Date() } });
      if (t.appointmentId) await tx.appointment.update({ where: { id: t.appointmentId }, data: { status: 'completed' } });
    });
    return this.findOne(id);
  }

  async markAbsent(id: string) {
    await this.transition(id, ['waiting', 'called'], async (tx, t) => {
      await tx.queueTicket.update({ where: { id }, data: { status: 'absent', endedAt: new Date() } });
      if (t.appointmentId) await tx.appointment.update({ where: { id: t.appointmentId }, data: { status: 'no_show' } });
    });
    return this.findOne(id);
  }

  async cancel(id: string) {
    await this.transition(id, ['waiting', 'called'], (tx) =>
      tx.queueTicket.update({ where: { id }, data: { status: 'cancelled', endedAt: new Date() } }));
    return this.findOne(id);
  }

  async changePriority(id: string, dto: ChangePriorityDto) {
    await this.transition(id, ['waiting'], (tx) =>
      tx.queueTicket.update({ where: { id }, data: { priority: dto.priority, triageLevel: dto.triageLevel } }));
    return this.findOne(id);
  }

  /** Orientation vers un autre praticien : nouveau ticket, l'heure d'arrivée est conservée. */
  async transfer(id: string, dto: TransferDto, user: AuthUser) {
    const newId = await this.prisma.withAudit(async (tx) => {
      const t = await tx.queueTicket.findUnique({ where: { id } });
      if (!t) throw new NotFoundException('Ticket introuvable');
      if (!['waiting', 'called', 'in_consultation'].includes(t.status)) {
        throw new ConflictException(`Ticket ${t.ticketNo} : statut « ${t.status} », transfert impossible`);
      }
      if (t.staffId === dto.staffId) throw new BadRequestException('Le patient est déjà orienté vers ce praticien');
      await tx.queueTicket.update({ where: { id }, data: { status: 'transferred', endedAt: new Date() } });
      const created = await this.createInTx(tx, {
        patientId: t.patientId, staffId: dto.staffId, priority: t.priority as Priority, triageLevel: t.triageLevel ?? undefined,
        reason: dto.reason ?? t.reason ?? undefined, appointmentId: t.appointmentId ?? undefined, createdBy: user.id,
      });
      await tx.queueTicket.update({ where: { id: created.id }, data: { arrivedAt: t.arrivedAt, transferredFromId: t.id } });
      return created.id;
    });
    return this.findOne(newId);
  }

  // ------------------------------------------------------------------
  // Écran de la salle d'attente (public, sans aucun nom de patient)
  // ------------------------------------------------------------------
  async display() {
    const today = sqlDate(localDate());
    const [calling, waiting] = await Promise.all([
      this.prisma.queueTicket.findMany({
        where: { queueDate: today, status: { in: ['called', 'in_consultation'] } },
        include: { staff: true, department: true },
        orderBy: { calledAt: 'desc' }, take: 8,
      }),
      this.prisma.queueTicket.groupBy({ by: ['staffId'], where: { queueDate: today, status: 'waiting' }, _count: true }),
    ]);
    const staffNames = new Map(
      (await this.prisma.staff.findMany({ where: { id: { in: waiting.map((w) => w.staffId).filter((x): x is string => !!x) } } }))
        .map((s) => [s.id, `${s.title ?? 'Dr'} ${s.lastName}`]),
    );
    return {
      updatedAt: new Date(),
      time: localTime(new Date()),
      calling: calling.map((t) => ({
        ticketNo: t.ticketNo,
        status: t.status === 'called' ? 'Appelé' : 'En consultation',
        doctor: t.staff ? `${t.staff.title ?? 'Dr'} ${t.staff.lastName}` : (t.department?.name ?? null),
        calledAt: t.calledAt && localTime(t.calledAt),
      })),
      waitingByDoctor: waiting.map((w) => ({ doctor: w.staffId ? staffNames.get(w.staffId) ?? null : 'Accueil', waiting: w._count })),
    };
  }

  // ------------------------------------------------------------------
  // Statistiques du jour (temps d'attente)
  // ------------------------------------------------------------------
  async stats(date?: string) {
    const d = date ?? localDate();
    const rows = await this.prisma.$queryRaw<
      { staff_id: string | null; doctor: string | null; total: number; waiting: number; done: number; absent: number; avg_wait: number | null; avg_consult: number | null }[]
    >`
      SELECT q.staff_id, COALESCE(s.title, 'Dr') || ' ' || s.last_name AS doctor,
             count(*)::int AS total,
             count(*) FILTER (WHERE q.status = 'waiting')::int AS waiting,
             count(*) FILTER (WHERE q.status = 'done')::int AS done,
             count(*) FILTER (WHERE q.status = 'absent')::int AS absent,
             round(avg(extract(epoch FROM q.called_at - q.arrived_at) / 60) FILTER (WHERE q.called_at IS NOT NULL))::int AS avg_wait,
             round(avg(extract(epoch FROM q.ended_at - q.started_at) / 60) FILTER (WHERE q.status = 'done'))::int AS avg_consult
        FROM queue_tickets q LEFT JOIN staff s ON s.id = q.staff_id
       WHERE q.queue_date = ${d}::date AND q.status <> 'transferred'
       GROUP BY q.staff_id, s.title, s.last_name
       ORDER BY total DESC`;
    return {
      date: d,
      byDoctor: rows.map((r) => ({
        staffId: r.staff_id, doctor: r.doctor ?? 'Non affecté', total: r.total, waiting: r.waiting, done: r.done, absent: r.absent,
        averageWaitMinutes: r.avg_wait, averageConsultationMinutes: r.avg_consult,
      })),
    };
  }

  // ------------------------------------------------------------------
  private async transition(
    id: string,
    allowed: string[],
    fn: (tx: Tx, t: { appointmentId: string | null; calledAt: Date | null; ticketNo: string }) => Promise<unknown>,
  ) {
    await this.prisma.withAudit(async (tx) => {
      const t = await tx.queueTicket.findUnique({ where: { id } });
      if (!t) throw new NotFoundException('Ticket introuvable');
      if (!allowed.includes(t.status)) {
        throw new ConflictException(`Ticket ${t.ticketNo} : action impossible au statut « ${STATUS_FR[t.status] ?? t.status} »`);
      }
      await fn(tx, t);
    });
  }

  private map(t: TicketRow) {
    const now = new Date();
    const waitEnd = t.calledAt ?? (t.status === 'waiting' ? now : t.endedAt ?? now);
    return {
      id: t.id,
      ticketNo: t.ticketNo,
      date: t.queueDate.toISOString().slice(0, 10),
      status: t.status,
      statusLabel: STATUS_FR[t.status],
      priority: t.priority,
      priorityLabel: PRIORITY_LABEL[t.priority as Priority],
      triageLevel: t.triageLevel,
      reason: t.reason,
      patient: {
        id: t.patient.id, patientNo: t.patient.patientNo, name: `${t.patient.lastName} ${t.patient.firstName}`,
        age: ageAt(t.patient.dob), sex: t.patient.sex,
      },
      doctor: t.staff && { id: t.staff.id, name: `${t.staff.title ?? 'Dr'} ${t.staff.lastName}`, specialty: t.staff.specialty?.name ?? null },
      department: t.department?.name ?? null,
      appointmentId: t.appointmentId,
      arrivedAt: t.arrivedAt,
      arrivedTime: localTime(t.arrivedAt),
      calledAt: t.calledAt,
      callCount: t.callCount,
      startedAt: t.startedAt,
      endedAt: t.endedAt,
      waitingMinutes: Math.max(0, Math.round((waitEnd.getTime() - t.arrivedAt.getTime()) / 60_000)),
    };
  }
}

const STATUS_FR: Record<string, string> = {
  waiting: 'En attente', called: 'Appelé', in_consultation: 'En consultation', done: 'Terminé',
  absent: 'Absent', transferred: 'Transféré', cancelled: 'Annulé',
};
