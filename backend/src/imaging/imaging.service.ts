import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ageAt, paginate } from '../common/pagination.js';
import { addDays, localDate, localDateTime, localTime } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { CancelImagingDto, ImagingQueryDto, ImagingReportDto, PerformImagingDto, ScheduleImagingDto } from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;

export const IMAGING_STATUS_FR: Record<string, string> = {
  requested: 'Demandé (à planifier)', scheduled: 'Planifié', performed: 'Réalisé (compte rendu à faire)', reported: 'Compte rendu disponible', cancelled: 'Annulé',
};
export const MODALITY_FR: Record<string, string> = {
  xray: 'Radiographie', ultrasound: 'Échographie', ct: 'Scanner', mri: 'IRM', mammography: 'Mammographie', ecg: 'ECG', endoscopy: 'Endoscopie', other: 'Autre',
};
const PRIORITY_FR: Record<string, string> = { routine: 'Normale', urgent: 'Urgente', stat: 'Immédiate' };

const include = {
  patient: true, exam: true, requestedByStaff: true, performedByStaff: true,
  imagingReport: { include: { reportedByStaff: true } },
} satisfies Prisma.ImagingRequestInclude;
type Full = Prisma.ImagingRequestGetPayload<{ include: typeof include }>;

@Injectable()
export class ImagingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async list(q: ImagingQueryDto, user: AuthUser) {
    const pendingOnly = !q.status && q.pending !== false;
    const where: Prisma.ImagingRequestWhereInput = {
      ...(q.status ? { status: q.status } : pendingOnly ? { status: { in: ['requested', 'scheduled', 'performed'] } } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.modality ? { exam: { modality: q.modality } } : {}),
      ...(q.mine ? { requestedBy: user.staffId ?? '00000000-0000-0000-0000-000000000000' } : {}),
      ...(q.scheduledOn ? { scheduledAt: { gte: localDateTime(q.scheduledOn, '00:00'), lt: localDateTime(addDays(q.scheduledOn, 1), '00:00') } } : {}),
    };
    const worklist = pendingOnly || !!q.scheduledOn;
    const [rows, total] = await Promise.all([
      this.prisma.imagingRequest.findMany({
        where, include, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        orderBy: worklist
          ? [{ priority: 'desc' }, { scheduledAt: { sort: 'asc', nulls: 'last' } }, { requestedAt: 'asc' }]
          : [{ requestedAt: 'desc' }],
      }),
      this.prisma.imagingRequest.count({ where }),
    ]);
    return paginate(rows.map((r) => ({
      id: r.id, requestNo: r.requestNo, requestedAt: r.requestedAt, scheduledAt: r.scheduledAt, performedAt: r.performedAt,
      priority: r.priority, priorityLabel: PRIORITY_FR[r.priority], status: r.status, statusLabel: IMAGING_STATUS_FR[r.status],
      exam: { code: r.exam.code, name: r.exam.name, modality: r.exam.modality, modalityLabel: MODALITY_FR[r.exam.modality] },
      patient: { id: r.patient.id, patientNo: r.patient.patientNo, name: `${r.patient.lastName} ${r.patient.firstName}`, age: ageAt(r.patient.dob), sex: r.patient.sex },
      prescriber: staffName(r.requestedByStaff),
      conclusion: r.imagingReport?.isFinal ? r.imagingReport.conclusion : null,
    })), total, q);
  }

  async findOne(id: string, user: AuthUser, purpose?: string) {
    const r = await this.load(id);
    await this.audit.log({ action: 'read', entity: 'imaging_requests', entityId: id, patientId: r.patientId, purpose: purpose ?? 'Non précisée' });
    return this.map(r, user);
  }

  /** Planifier (ou replanifier) ; le patient reçoit la date et les consignes de préparation par SMS. */
  async schedule(id: string, dto: ScheduleImagingDto, user: AuthUser) {
    await this.staffOf(user);
    const r = await this.load(id);
    if (!['requested', 'scheduled'].includes(r.status)) throw new ConflictException(`Examen ${IMAGING_STATUS_FR[r.status].toLowerCase()} : il ne peut plus être planifié`);
    const at = localDateTime(dto.date, dto.time);
    if (at.getTime() < Date.now() - 5 * 60_000) throw new BadRequestException('La date choisie est déjà passée');
    await this.prisma.withAudit(async (tx) => {
      await tx.imagingRequest.update({ where: { id }, data: { status: 'scheduled', scheduledAt: at } });
      await tx.notification.updateMany({ where: { relatedType: 'imaging_request', relatedId: id, templateCode: 'IMG_APPOINTMENT', status: 'queued' }, data: { status: 'cancelled' } });
      if (dto.sendSms !== false) {
        await this.notifications.queuePatientSms(tx, r.patientId, 'IMG_APPOINTMENT', {
          'exam.name': r.exam.name, 'exam.date': localDate(at).split('-').reverse().join('/'), 'exam.time': localTime(at),
          'exam.preparation': r.exam.preparation ?? '',
        }, { type: 'imaging_request', id });
      }
    });
    return this.findOne(id, user, 'Planification de l\'examen');
  }

  async perform(id: string, dto: PerformImagingDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const r = await this.load(id);
    if (!['requested', 'scheduled'].includes(r.status)) throw new ConflictException(`Examen ${IMAGING_STATUS_FR[r.status].toLowerCase()}`);
    const at = dto.performedAt ? new Date(dto.performedAt) : new Date();
    if (at.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException('L\'heure de réalisation ne peut pas être dans le futur');
    if (at < r.requestedAt) throw new BadRequestException('L\'examen ne peut pas être réalisé avant d\'avoir été demandé');
    await this.prisma.withAudit((tx) => tx.imagingRequest.update({ where: { id }, data: { status: 'performed', performedAt: at, performedBy: staff.id } }));
    return this.findOne(id, user, 'Réalisation de l\'examen');
  }

  /**
   * Compte rendu : brouillon modifiable, puis définitif (« final: true »).
   * Définitif : le médecin prescripteur est prévenu et le patient reçoit un SMS.
   */
  async report(id: string, dto: ImagingReportDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const r = await this.load(id);
    if (r.status === 'cancelled') throw new ConflictException('Cet examen est annulé');
    if (['requested', 'scheduled'].includes(r.status)) throw new ConflictException('L\'examen n\'est pas encore réalisé : enregistrez d\'abord sa réalisation');
    if (r.imagingReport?.isFinal) throw new ConflictException('Le compte rendu est définitif : il ne peut plus être modifié');
    const now = new Date();
    const data = {
      technique: dto.technique ?? null, findings: dto.findings, conclusion: dto.conclusion, dicomStudyUid: dto.dicomStudyUid ?? r.imagingReport?.dicomStudyUid ?? null,
      reportedBy: staff.id, reportedAt: now, isFinal: !!dto.final, finalizedAt: dto.final ? now : null,
    };
    await this.prisma.withAudit(async (tx) => {
      if (r.imagingReport) await tx.imagingReport.update({ where: { id: r.imagingReport.id }, data });
      else await tx.imagingReport.create({ data: { ...data, requestId: id, patientId: r.patientId } });
      if (dto.final) {
        await tx.imagingRequest.update({ where: { id }, data: { status: 'reported' } });
        const patient = `${r.patient.lastName} ${r.patient.firstName}`;
        await this.notifications.notifyStaff(tx, r.requestedBy, `Compte rendu disponible : ${patient}`,
          `${r.exam.name} (${r.requestNo}). Conclusion : ${dto.conclusion}`, { type: 'imaging_request', id, patientId: r.patientId });
        await this.notifications.queuePatientSms(tx, r.patientId, 'IMG_RESULT_READY', { 'exam.name': r.exam.name }, { type: 'imaging_request', id }, { once: true });
      }
    });
    return this.findOne(id, user, dto.final ? 'Compte rendu définitif' : 'Rédaction du compte rendu');
  }

  async cancel(id: string, dto: CancelImagingDto, user: AuthUser) {
    const r = await this.load(id);
    if (r.requestedBy !== user.staffId && !user.permissions.includes('imaging:perform')) {
      throw new ForbiddenException('Seuls le prescripteur et le service d\'imagerie peuvent annuler cet examen');
    }
    if (!['requested', 'scheduled'].includes(r.status)) throw new ConflictException(`Examen ${IMAGING_STATUS_FR[r.status].toLowerCase()} : il ne peut plus être annulé`);
    await this.prisma.withAudit(async (tx) => {
      await tx.imagingRequest.update({ where: { id }, data: { status: 'cancelled', cancelledReason: dto.reason } });
      await tx.notification.updateMany({ where: { relatedType: 'imaging_request', relatedId: id, status: 'queued' }, data: { status: 'cancelled' } });
    });
    return this.findOne(id, user, 'Annulation de l\'examen');
  }

  private map(r: Full, user: AuthUser) {
    const rep = r.imagingReport;
    const canSeeDraft = user.permissions.includes('imaging:report');
    return {
      id: r.id, requestNo: r.requestNo, status: r.status, statusLabel: IMAGING_STATUS_FR[r.status],
      priority: r.priority, priorityLabel: PRIORITY_FR[r.priority], requestedAt: r.requestedAt, clinicalInfo: r.clinicalInfo,
      consultationId: r.consultationId, price: num(r.price), cancelledReason: r.cancelledReason,
      exam: {
        code: r.exam.code, name: r.exam.name, modality: r.exam.modality, modalityLabel: MODALITY_FR[r.exam.modality],
        bodyPart: r.exam.bodyPart, durationMinutes: r.exam.durationMinutes, preparation: r.exam.preparation,
      },
      patient: { id: r.patient.id, patientNo: r.patient.patientNo, name: `${r.patient.lastName} ${r.patient.firstName}`, age: ageAt(r.patient.dob), sex: r.patient.sex },
      prescriber: { id: r.requestedBy, name: staffName(r.requestedByStaff) },
      scheduledAt: r.scheduledAt, performedAt: r.performedAt, performedBy: staffName(r.performedByStaff),
      report: rep && (rep.isFinal || canSeeDraft) ? {
        id: rep.id, isFinal: rep.isFinal, statusLabel: rep.isFinal ? 'Définitif' : 'Brouillon',
        technique: rep.technique, findings: rep.findings, conclusion: rep.conclusion,
        reportedBy: staffName(rep.reportedByStaff), reportedAt: rep.reportedAt, finalizedAt: rep.finalizedAt, dicomStudyUid: rep.dicomStudyUid,
      } : null,
      reportInProgress: !!rep && !rep.isFinal && !canSeeDraft,
    };
  }

  private async load(id: string): Promise<Full> {
    const r = await this.prisma.imagingRequest.findUnique({ where: { id }, include });
    if (!r) throw new NotFoundException('Demande d\'imagerie introuvable');
    return r;
  }

  private async staffOf(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s;
  }
}
