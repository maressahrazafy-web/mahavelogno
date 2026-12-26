import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { pickBatches } from '../pharmacy/stock-picker.js';
import { addDays, localDate, localDateTime, localTime } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { CarePlanItemDto, GiveDto, MarQueryDto, NoteDto, NotGivenDto, NursingActDto, PrnDto, RoundsQueryDto, StopCareDto } from './dto.js';

const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;
export const ADMIN_FR: Record<string, string> = {
  scheduled: 'Prévue', given: 'Donnée', refused: 'Refusée par le patient', missed: 'Oubliée', held: 'Suspendue', not_available: 'Médicament indisponible',
};
const NOTE_FR: Record<string, string> = { observation: 'Observation', handover: 'Transmission', incident: 'Incident', alert: 'Alerte' };
const DEFAULT_TIMES: Record<string, string[]> = { 1: ['08:00'], 2: ['08:00', '20:00'], 3: ['08:00', '14:00', '20:00'], 4: ['06:00', '12:00', '18:00', '00:00'] };
/** Sans durée prescrite, les prises sont planifiées pour 3 jours (à renouveler). */
const DEFAULT_DAYS = 3;
const MAX_DOSES = 500;

@Injectable()
export class NursingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------------
  // Plan d'administration (créé avec l'ordonnance hospitalière)
  // ------------------------------------------------------------------
  /** Crée une prise prévue par horaire, à partir de la prochaine heure de prise. */
  async scheduleForPrescription(tx: Tx, prescriptionId: string): Promise<number> {
    const p = await tx.prescription.findUniqueOrThrow({ where: { id: prescriptionId }, include: { prescriptionLines: true, stay: true } });
    if (!p.stay) return 0;
    const times = await this.adminTimes(p.stay.facilityId);
    const now = Date.now();
    let created = 0;
    for (const l of p.prescriptionLines) {
      if (l.isPrn || !l.timesPerDay) continue;
      const slots = times[String(l.timesPerDay)]
        ?? Array.from({ length: l.timesPerDay }, (_, i) => {
          const m = (8 * 60 + Math.round((i * 24 * 60) / l.timesPerDay!)) % (24 * 60);
          return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
        });
      const sorted = [...slots].sort();
      const total = Math.min(l.timesPerDay * (l.durationDays ?? DEFAULT_DAYS), MAX_DOSES);
      const out: Date[] = [];
      for (let day = localDate(); out.length < total; day = addDays(day, 1)) {
        for (const t of sorted) {
          const at = localDateTime(day, t);
          if (at.getTime() >= now - 30 * 60_000 && out.length < total) out.push(at);
        }
      }
      await tx.medicationAdministration.createMany({
        data: out.map((at) => ({ stayId: p.stay!.id, patientId: p.patientId, prescriptionLineId: l.id, scheduledAt: at, route: l.route })),
      });
      created += out.length;
    }
    return created;
  }

  /** Plan d'administration d'un jour pour un séjour. */
  async mar(stayId: string, q: MarQueryDto) {
    const stay = await this.stay(stayId);
    const day = q.date ?? localDate();
    const rows = await this.prisma.medicationAdministration.findMany({
      where: { stayId, scheduledAt: { gte: localDateTime(day, '00:00'), lt: localDateTime(addDays(day, 1), '00:00') } },
      include: { prescriptionLine: { include: { drug: true, prescription: true } }, administeredByStaff: true, batch: true },
      orderBy: { scheduledAt: 'asc' },
    });
    const prn = await this.prisma.prescriptionLine.findMany({
      where: { isPrn: true, prescription: { stayId, status: 'active' } }, include: { drug: true },
    });
    const early = await this.earlyMinutes(stay.facilityId);
    return {
      stayId, date: day, patient: `${stay.patient.lastName} ${stay.patient.firstName}`, patientNo: stay.patient.patientNo,
      administrations: rows.map((a) => this.mapAdmin(a, early)),
      asNeeded: prn.map((l) => ({ prescriptionLineId: l.id, drug: l.drug.name, dose: l.dose, frequency: l.frequency, instructions: l.instructions })),
    };
  }

  /** Tournée infirmière : prises en retard et à venir dans tout le service. */
  async rounds(q: RoundsQueryDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const until = new Date(Date.now() + (q.hours ?? 2) * 3_600_000);
    const rows = await this.prisma.medicationAdministration.findMany({
      where: {
        status: 'scheduled', scheduledAt: { lte: until },
        stay: { status: 'admitted', facilityId: staff.facilityId, ...(q.departmentCode ? { department: { code: q.departmentCode } } : {}) },
      },
      include: {
        prescriptionLine: { include: { drug: true, prescription: true } }, administeredByStaff: true, batch: true,
        stay: { include: { patient: true, bedAssignments: { where: { endAt: null }, include: { bed: { include: { room: true } } } } } },
      },
      orderBy: { scheduledAt: 'asc' },
      take: 300,
    });
    const early = await this.earlyMinutes(staff.facilityId);
    const items = rows.map((a) => {
      const bed = a.stay.bedAssignments[0]?.bed;
      return {
        ...this.mapAdmin(a, early),
        stayId: a.stayId, patient: `${a.stay.patient.lastName} ${a.stay.patient.firstName}`, patientNo: a.stay.patient.patientNo,
        bed: bed ? `${bed.room.roomNo} / ${bed.label}` : null,
      };
    });
    return { late: items.filter((i) => i.late).length, items };
  }

  /**
   * Prise donnée. Contrôles : prise pas encore tracée, ordonnance toujours active,
   * pas trop tôt, bon patient (bracelet) et bon médicament (code ou lot) si scannés.
   * Les unités sont sorties du stock (lot qui expire le premier).
   */
  async give(adminId: string, dto: GiveDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const a = await this.loadAdmin(adminId);
    if (a.status !== 'scheduled') throw new ConflictException(`Prise déjà tracée : ${ADMIN_FR[a.status].toLowerCase()}`);
    const early = await this.earlyMinutes(a.stay.facilityId);
    if (a.scheduledAt.getTime() - Date.now() > early * 60_000) {
      throw new BadRequestException(`Trop tôt : cette prise est prévue à ${localTime(a.scheduledAt)} (au plus tôt ${early} minutes avant)`);
    }
    await this.prisma.withAudit((tx) => this.giveInTx(tx, a, dto, staff.id, user.id));
    return this.mapAdmin(await this.loadAdmin(adminId), early);
  }

  /** Médicament « si besoin » donné à la demande. */
  async giveAsNeeded(stayId: string, dto: PrnDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const stay = await this.stay(stayId);
    if (stay.status !== 'admitted') throw new ConflictException('Le patient n\'est pas hospitalisé');
    const line = await this.prisma.prescriptionLine.findUnique({ where: { id: dto.prescriptionLineId }, include: { prescription: true } });
    if (!line || line.prescription.stayId !== stayId) throw new BadRequestException('Cette ligne ne fait pas partie des ordonnances du séjour');
    if (!line.isPrn) throw new BadRequestException('Ce médicament n\'est pas prescrit « si besoin » : utilisez la prise prévue du plan');
    const id = await this.prisma.withAudit(async (tx) => {
      const created = await tx.medicationAdministration.create({
        data: { stayId, patientId: stay.patientId, prescriptionLineId: line.id, scheduledAt: new Date(), route: line.route },
      });
      const a = await tx.medicationAdministration.findUniqueOrThrow({ where: { id: created.id }, include: this.adminInclude });
      await this.giveInTx(tx, a, dto, staff.id, user.id);
      return created.id;
    });
    return this.mapAdmin(await this.loadAdmin(id), 60);
  }

  async notGiven(adminId: string, dto: NotGivenDto, user: AuthUser) {
    await this.staffOf(user);
    const a = await this.loadAdmin(adminId);
    if (a.status !== 'scheduled') throw new ConflictException(`Prise déjà tracée : ${ADMIN_FR[a.status].toLowerCase()}`);
    await this.prisma.withAudit(async (tx) => {
      await tx.medicationAdministration.update({ where: { id: adminId }, data: { status: dto.status, notes: dto.reason } });
      if (a.stay.attendingDoctorId && ['refused', 'not_available', 'held'].includes(dto.status)) {
        await this.notifications.notifyStaff(tx, a.stay.attendingDoctorId, `Prise non donnée : ${a.stay.patient.lastName} ${a.stay.patient.firstName}`,
          `${a.prescriptionLine.drug.name} de ${localTime(a.scheduledAt)} : ${ADMIN_FR[dto.status].toLowerCase()}. ${dto.reason}`,
          { type: 'stay', id: a.stayId, patientId: a.patientId });
      }
    });
    return this.mapAdmin(await this.loadAdmin(adminId), 60);
  }

  // ------------------------------------------------------------------
  // Plan de soins, actes, transmissions
  // ------------------------------------------------------------------
  async addCareItem(stayId: string, dto: CarePlanItemDto, user: AuthUser) {
    if (!user.permissions.includes('nursing:write') && !user.permissions.includes('hospital:request')) throw new ForbiddenException('Réservé à l\'équipe soignante et aux médecins');
    const staff = await this.staffOf(user);
    const stay = await this.stay(stayId);
    if (stay.status !== 'admitted') throw new ConflictException('Le patient n\'est pas hospitalisé');
    const act = dto.actCode ? await this.act(dto.actCode) : null;
    const c = await this.prisma.withAudit((tx) => tx.carePlanItem.create({
      data: { stayId, description: dto.description, frequency: dto.frequency, actId: act?.id ?? null, endAt: dto.endAt ? new Date(dto.endAt) : null, prescribedBy: staff.id },
    }));
    return { id: c.id, description: c.description, frequency: c.frequency, act: act?.code ?? null, status: c.status, startAt: c.startAt, endAt: c.endAt };
  }

  async stopCareItem(id: string, dto: StopCareDto, user: AuthUser) {
    if (!user.permissions.includes('nursing:write') && !user.permissions.includes('hospital:request')) throw new ForbiddenException('Réservé à l\'équipe soignante et aux médecins');
    const c = await this.prisma.carePlanItem.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Soin introuvable');
    if (c.status !== 'active') throw new ConflictException('Ce soin est déjà arrêté');
    await this.prisma.withAudit((tx) => tx.carePlanItem.update({ where: { id }, data: { status: 'stopped', endAt: new Date() } }));
    await this.audit.log({ action: 'update', entity: 'care_plan_items', entityId: id, purpose: `Arrêt : ${dto.reason}` });
    return { id, status: 'stopped' };
  }

  /** Soin réalisé (facturé sur la facture du séjour s'il correspond à un acte du tarif). */
  async addNursingAct(stayId: string, dto: NursingActDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const stay = await this.stay(stayId);
    if (stay.status !== 'admitted') throw new ConflictException('Le patient n\'est pas hospitalisé');
    const item = dto.carePlanItemId ? await this.prisma.carePlanItem.findUnique({ where: { id: dto.carePlanItemId }, include: { act: true } }) : null;
    if (dto.carePlanItemId && (!item || item.stayId !== stayId)) throw new BadRequestException('Ce soin ne fait pas partie du plan de soins du séjour');
    if (item && item.status !== 'active') throw new ConflictException('Ce soin a été arrêté');
    const act = dto.actCode ? await this.act(dto.actCode) : item?.act ?? null;
    const description = dto.description ?? item?.description ?? act?.name;
    if (!description) throw new BadRequestException('Décrivez le soin réalisé (description, actCode ou carePlanItemId)');
    const n = await this.prisma.withAudit((tx) => tx.nursingAct.create({
      data: { patientId: stay.patientId, stayId, carePlanItemId: item?.id ?? null, actId: act?.id ?? null, description, nurseId: staff.id, notes: dto.notes ?? null },
    }));
    return { id: n.id, description: n.description, act: act?.code ?? null, billable: !!act, price: act ? Number(act.price) : null, performedAt: n.performedAt, nurse: staffName(staff) };
  }

  async addNote(stayId: string, dto: NoteDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const stay = await this.stay(stayId);
    if (stay.status !== 'admitted') throw new ConflictException('Le patient n\'est pas hospitalisé');
    const type = dto.type ?? 'observation';
    const notify = !!dto.notifyDoctor || type === 'alert' || type === 'incident';
    const n = await this.prisma.withAudit(async (tx) => {
      const created = await tx.nursingNote.create({ data: { patientId: stay.patientId, stayId, authorId: staff.id, noteType: type, content: dto.content, notifyDoctor: notify } });
      if (notify && stay.attendingDoctorId) {
        await this.notifications.notifyStaff(tx, stay.attendingDoctorId, `${NOTE_FR[type]} : ${stay.patient.lastName} ${stay.patient.firstName}`,
          `${dto.content} (${staffName(staff)})`, { type: 'stay', id: stayId, patientId: stay.patientId });
      }
      return created;
    });
    return { id: n.id, type: n.noteType, typeLabel: NOTE_FR[n.noteType], content: n.content, notifyDoctor: n.notifyDoctor, createdAt: n.createdAt, author: staffName(staff) };
  }

  /** Le médecin a pris connaissance d'un signalement. */
  async acknowledge(noteId: string, user: AuthUser) {
    const staff = await this.staffOf(user);
    const n = await this.prisma.nursingNote.findUnique({ where: { id: noteId } });
    if (!n) throw new NotFoundException('Transmission introuvable');
    if (!n.notifyDoctor) throw new BadRequestException('Cette transmission n\'était pas signalée au médecin');
    if (n.acknowledgedAt) throw new ConflictException('Déjà pris en compte');
    await this.prisma.withAudit((tx) => tx.nursingNote.update({ where: { id: noteId }, data: { acknowledgedBy: staff.id, acknowledgedAt: new Date() } }));
    return { id: noteId, acknowledgedBy: staffName(staff), acknowledgedAt: new Date() };
  }

  /** Signalements à prendre en compte pour mes patients (ou tout le service). */
  async pendingAlerts(user: AuthUser, mine: boolean) {
    const rows = await this.prisma.nursingNote.findMany({
      where: { notifyDoctor: true, acknowledgedAt: null, stay: { status: 'admitted', ...(mine ? { attendingDoctorId: user.staffId ?? '00000000-0000-0000-0000-000000000000' } : {}) } },
      include: { author: true, stay: { include: { patient: true } } }, orderBy: { createdAt: 'asc' },
    });
    return rows.map((n) => ({
      id: n.id, type: n.noteType, typeLabel: NOTE_FR[n.noteType], content: n.content, createdAt: n.createdAt, author: staffName(n.author),
      stayId: n.stayId, patient: n.stay ? `${n.stay.patient.lastName} ${n.stay.patient.firstName}` : null,
    }));
  }

  // ------------------------------------------------------------------
  private adminInclude = {
    prescriptionLine: { include: { drug: true, prescription: true } }, administeredByStaff: true, batch: true,
    stay: { include: { patient: true } },
  } as const;

  private async giveInTx(
    tx: Tx,
    a: Awaited<ReturnType<NursingService['loadAdmin']>>,
    dto: GiveDto, staffId: string, userId: string,
  ) {
    if (a.stay.status !== 'admitted') throw new ConflictException('Le patient n\'est plus hospitalisé');
    if (!['active', 'partially_dispensed'].includes(a.prescriptionLine.prescription.status)) {
      throw new ConflictException('La prescription a été arrêtée : ne donnez pas ce médicament');
    }
    const drug = a.prescriptionLine.drug;
    let patientOk: boolean | null = null;
    let drugOk: boolean | null = null;
    if (dto.patientBarcode) {
      patientOk = dto.patientBarcode.trim().toUpperCase() === a.stay.patient.patientNo.toUpperCase();
      if (!patientOk) throw new ConflictException({ code: 'WRONG_PATIENT', message: `MAUVAIS PATIENT : ce médicament est prescrit à ${a.stay.patient.lastName} ${a.stay.patient.firstName} (${a.stay.patient.patientNo})` });
    }
    if (dto.drugBarcode) {
      const lots = await tx.stockBatch.findMany({ where: { drugId: drug.id }, select: { batchNo: true } });
      drugOk = dto.drugBarcode === drug.code || lots.some((l) => l.batchNo === dto.drugBarcode);
      if (!drugOk) throw new ConflictException({ code: 'WRONG_DRUG', message: `MAUVAIS MÉDICAMENT : la prescription est ${drug.name} (${drug.code})` });
    }
    const units = dto.units ?? 1;
    let picks;
    try {
      picks = await pickBatches(tx, a.stay.facilityId, drug, units, { lock: true });
    } catch {
      throw new ConflictException({ code: 'OUT_OF_STOCK', message: `${drug.name} : stock insuffisant à la pharmacie. Tracez la prise « non disponible » et prévenez le médecin` });
    }
    for (const p of picks) {
      await tx.stockMovement.create({
        data: { batchId: p.batch.id, movementType: 'administration', quantity: -p.take, referenceType: 'medication_administration', referenceId: a.id, performedBy: userId },
      });
    }
    await tx.medicationAdministration.update({
      where: { id: a.id },
      data: {
        status: 'given', administeredAt: new Date(), administeredBy: staffId, doseGiven: dto.doseGiven ?? a.prescriptionLine.dose,
        route: a.prescriptionLine.route, batchId: picks[0].batch.id, patientBarcodeOk: patientOk, drugBarcodeOk: drugOk, notes: dto.notes ?? null,
      },
    });
  }

  private mapAdmin(a: Awaited<ReturnType<NursingService['loadAdmin']>> | (Omit<Awaited<ReturnType<NursingService['loadAdmin']>>, 'stay'>), early: number) {
    const now = Date.now();
    const l = a.prescriptionLine;
    return {
      id: a.id, scheduledAt: a.scheduledAt, time: localTime(a.scheduledAt), status: a.status, statusLabel: ADMIN_FR[a.status],
      drug: { code: l.drug.code, name: l.drug.name }, dose: l.dose, route: l.route, instructions: l.instructions, prescriptionNo: l.prescription.prescriptionNo,
      late: a.status === 'scheduled' && a.scheduledAt.getTime() < now - 60 * 60_000,
      canGiveNow: a.status === 'scheduled' && a.scheduledAt.getTime() - now <= early * 60_000,
      administeredAt: a.administeredAt, administeredBy: staffName(a.administeredByStaff), doseGiven: a.doseGiven,
      batchNo: a.batch?.batchNo ?? null, patientChecked: a.patientBarcodeOk, drugChecked: a.drugBarcodeOk, notes: a.notes,
    };
  }

  private async loadAdmin(id: string) {
    const a = await this.prisma.medicationAdministration.findUnique({ where: { id }, include: this.adminInclude });
    if (!a) throw new NotFoundException('Prise introuvable');
    return a;
  }

  private async stay(id: string) {
    const s = await this.prisma.stay.findUnique({ where: { id }, include: { patient: true } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    return s;
  }

  private async act(code: string) {
    const act = await this.prisma.medicalAct.findFirst({ where: { code, isActive: true } });
    if (!act) throw new BadRequestException(`Acte « ${code} » inconnu (voir GET /billing/acts)`);
    return act;
  }

  private async setting<T>(facilityId: string, key: string, def: T): Promise<T> {
    const rows = await this.prisma.setting.findMany({ where: { key, OR: [{ facilityId }, { facilityId: null }] } });
    const v = (rows.find((x) => x.facilityId === facilityId) ?? rows[0])?.value;
    return (v ?? def) as T;
  }

  private adminTimes(facilityId: string) { return this.setting<Record<string, string[]>>(facilityId, 'hospital.administration_times', DEFAULT_TIMES); }
  private async earlyMinutes(facilityId: string) { return Number(await this.setting(facilityId, 'hospital.early_administration_minutes', 60)) || 60; }

  async staffOf(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s;
  }
}
