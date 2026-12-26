import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { PatientsService } from '../patients/patients.service.js';
import { PrescriptionsService, prescriptionInclude } from '../prescriptions/prescriptions.service.js';
import { ageAt, paginate } from '../common/pagination.js';
import { addDays, formatFr, localDate, localDateTime, sqlDate } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { CreateVitalsDto } from '../patients/dto.js';
import type {
  AddDiagnosisDto, AddendumDto, CloseConsultationDto, ConsultationsQueryDto, CreateCertificateDto, CreateImagingRequestDto,
  CreateLabRequestDto, OpenConsultationDto, UpdateConsultationDto,
} from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const drName = (s: { title: string | null; lastName: string; firstName: string }) => `${s.title ?? 'Dr'} ${s.lastName} ${s.firstName}`;

const STATUS_FR: Record<string, string> = { open: 'En cours', closed: 'Clôturée', cancelled: 'Annulée' };
const TYPE_FR: Record<string, string> = {
  first_visit: 'Première consultation', follow_up: 'Consultation de suivi', emergency: 'Urgence',
  chronic_follow_up: 'Suivi de maladie chronique', teleconsultation: 'Téléconsultation', inpatient_round: 'Visite en hospitalisation',
};
const CERT_FR: Record<string, string> = {
  medical: 'Certificat médical', sick_leave: 'Certificat d\'arrêt de travail', fitness: 'Certificat d\'aptitude',
  school: 'Certificat médical scolaire', sport: 'Certificat de non contre-indication au sport', other: 'Certificat médical', death: 'Certificat de décès',
};

const detailInclude = {
  patient: { include: { medicalRecord: true } },
  staff: { include: { specialty: true } },
  queueTicket: true,
  appointment: true,
  diagnoses: { include: { icd10: true }, orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
  vitals: { orderBy: { measuredAt: 'desc' } },
  prescriptions: { include: prescriptionInclude, orderBy: { issuedAt: 'asc' } },
  medicalCertificates: { orderBy: { issuedAt: 'asc' } },
  labRequests: {
    include: { labRequestItems: { include: { test: true, labResults: { where: { status: 'validated' }, include: { test: true } } } } },
    orderBy: { requestedAt: 'asc' },
  },
  imagingRequests: { include: { exam: true, imagingReport: true }, orderBy: { requestedAt: 'asc' } },
  addenda: { include: { author: true }, orderBy: { createdAt: 'asc' } },
} satisfies Prisma.ConsultationInclude;

@Injectable()
export class ConsultationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly patients: PatientsService,
    private readonly prescriptions: PrescriptionsService,
  ) {}

  // ------------------------------------------------------------------
  // Ouverture (depuis un ticket de file d'attente, ou directement)
  // ------------------------------------------------------------------
  async open(dto: OpenConsultationDto, user: AuthUser) {
    const doctor = await this.currentDoctor(user);
    const patient = await this.prisma.patient.findFirst({ where: { id: dto.patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    if (patient.isDeceased) throw new BadRequestException('Ce patient est enregistré comme décédé');

    const already = await this.prisma.consultation.findFirst({ where: { patientId: dto.patientId, staffId: doctor.id, status: 'open' } });
    if (already) {
      throw new ConflictException({ code: 'CONSULTATION_ALREADY_OPEN', message: 'Une consultation est déjà en cours pour ce patient : reprenez-la', consultationId: already.id });
    }

    let ticket = null;
    if (dto.queueTicketId) {
      ticket = await this.prisma.queueTicket.findUnique({ where: { id: dto.queueTicketId } });
      if (!ticket) throw new NotFoundException('Ticket introuvable');
      if (ticket.patientId !== dto.patientId) throw new BadRequestException('Ce ticket appartient à un autre patient');
      if (!['waiting', 'called', 'in_consultation'].includes(ticket.status)) {
        throw new ConflictException(`Le ticket ${ticket.ticketNo} est terminé : il ne peut plus servir à une consultation`);
      }
    }
    const appointment = ticket?.appointmentId ? await this.prisma.appointment.findUnique({ where: { id: ticket.appointmentId } }) : null;
    const reason = dto.reason ?? ticket?.reason ?? appointment?.reason;
    if (!reason) throw new BadRequestException('Indiquez le motif de la consultation (« reason »)');

    const id = await this.prisma.withAudit(async (tx) => {
      if (ticket && ticket.status !== 'in_consultation') {
        await tx.queueTicket.update({
          where: { id: ticket.id },
          data: { status: 'in_consultation', staffId: doctor.id, calledAt: ticket.calledAt ?? new Date(), startedAt: new Date() },
        });
      }
      const c = await tx.consultation.create({
        data: {
          facilityId: doctor.facilityId, patientId: dto.patientId, staffId: doctor.id,
          appointmentId: appointment?.id, queueTicketId: ticket?.id,
          consultationType: dto.consultationType ?? (appointment ? 'follow_up' : 'first_visit'),
          templateCode: doctor.specialty?.code ?? null, reason,
        },
      });
      return c.id;
    });
    return this.findOne(id, user, 'Ouverture de la consultation');
  }

  // ------------------------------------------------------------------
  // Lecture
  // ------------------------------------------------------------------
  async list(q: ConsultationsQueryDto, user: AuthUser) {
    const where: Prisma.ConsultationWhereInput = {
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.mine ? { staffId: user.staffId ?? '00000000-0000-0000-0000-000000000000' } : q.staffId ? { staffId: q.staffId } : {}),
      ...(q.status ? { status: q.status } : {}),
      startedAt: {
        ...(q.from ? { gte: localDateTime(q.from, '00:00') } : {}),
        ...(q.to ? { lt: localDateTime(addDays(q.to, 1), '00:00') } : {}),
      },
    };
    const [rows, total] = await Promise.all([
      this.prisma.consultation.findMany({
        where, orderBy: { startedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        include: { patient: true, staff: true, diagnoses: { where: { isPrimary: true }, include: { icd10: true } } },
      }),
      this.prisma.consultation.count({ where }),
    ]);
    return paginate(
      rows.map((c) => ({
        id: c.id, startedAt: c.startedAt, closedAt: c.closedAt, status: c.status, statusLabel: STATUS_FR[c.status],
        type: c.consultationType, typeLabel: TYPE_FR[c.consultationType], reason: c.reason,
        patient: { id: c.patient.id, patientNo: c.patient.patientNo, name: `${c.patient.lastName} ${c.patient.firstName}`, age: ageAt(c.patient.dob) },
        doctor: drName(c.staff),
        primaryDiagnosis: c.diagnoses[0] ? { code: c.diagnoses[0].icd10Code, label: c.diagnoses[0].icd10.label } : null,
      })),
      total, q,
    );
  }

  /** Détail complet. La lecture est inscrite au journal d'audit avec sa finalité. */
  async findOne(id: string, user: AuthUser, purpose?: string) {
    const c = await this.prisma.consultation.findUnique({ where: { id }, include: detailInclude });
    if (!c) throw new NotFoundException('Consultation introuvable');
    await this.audit.log({ action: 'read', entity: 'consultations', entityId: id, patientId: c.patientId, purpose: purpose ?? 'Non précisée' });

    const allergies = await this.prisma.allergy.findMany({ where: { patientId: c.patientId, isActive: true } });
    return {
      id: c.id,
      status: c.status,
      statusLabel: STATUS_FR[c.status],
      type: c.consultationType,
      typeLabel: TYPE_FR[c.consultationType],
      startedAt: c.startedAt,
      closedAt: c.closedAt,
      canEdit: c.status === 'open' && c.staffId === user.staffId,
      patient: {
        id: c.patient.id, patientNo: c.patient.patientNo, name: `${c.patient.lastName} ${c.patient.firstName}`,
        age: ageAt(c.patient.dob), sex: c.patient.sex, bloodGroup: c.patient.medicalRecord?.bloodGroup ?? 'unknown',
        allergies: allergies.map((a) => ({ substance: a.substance, severity: a.severity, reaction: a.reaction })),
      },
      doctor: { id: c.staff.id, name: drName(c.staff), specialty: c.staff.specialty?.name ?? null },
      queueTicket: c.queueTicket && { id: c.queueTicket.id, ticketNo: c.queueTicket.ticketNo, status: c.queueTicket.status },
      appointmentId: c.appointmentId,
      reason: c.reason,
      historyOfIllness: c.historyOfIllness,
      clinicalExam: c.clinicalExam,
      structuredExam: c.structuredExam,
      observations: c.observations,
      conclusion: c.conclusion,
      followUpDate: c.followUpDate?.toISOString().slice(0, 10) ?? null,
      vitals: c.vitals.map((v) => ({
        id: v.id, measuredAt: v.measuredAt, systolicBp: v.systolicBp, diastolicBp: v.diastolicBp, heartRate: v.heartRate,
        respRate: v.respRate, temperatureC: num(v.temperatureC), spo2: v.spo2, weightKg: num(v.weightKg), heightCm: num(v.heightCm),
        bmi: num(v.bmi), glycemiaGL: num(v.glycemiaGL), painScore: v.painScore,
      })),
      diagnoses: c.diagnoses.map((d) => ({
        id: d.id, code: d.icd10Code, label: d.icd10.label, detail: d.label, isPrimary: d.isPrimary, certainty: d.certainty,
      })),
      prescriptions: c.prescriptions.map((p) => this.prescriptions.map(p)),
      certificates: c.medicalCertificates.map((m) => ({
        id: m.id, certificateNo: m.certificateNo, type: m.certificateType, title: CERT_FR[m.certificateType], restDays: m.restDays,
        validFrom: m.validFrom?.toISOString().slice(0, 10) ?? null, validTo: m.validTo?.toISOString().slice(0, 10) ?? null,
        content: m.content, issuedAt: m.issuedAt,
      })),
      labRequests: c.labRequests.map((r) => ({
        id: r.id, requestNo: r.requestNo, priority: r.priority, status: r.status, requestedAt: r.requestedAt, clinicalInfo: r.clinicalInfo,
        tests: r.labRequestItems.map((i) => ({ code: i.test.code, name: i.test.name, price: num(i.price), status: i.status })),
        results: r.labRequestItems.flatMap((i) => i.labResults).sort((a, b) => a.test.displayOrder - b.test.displayOrder).map((x) => ({
          code: x.test.code, name: x.test.name, value: x.valueNumeric != null ? num(x.valueNumeric) : x.valueText, unit: x.unit,
          reference: x.refText, flag: x.flag, isCritical: x.flag === 'critical_low' || x.flag === 'critical_high', validatedAt: x.validatedAt,
        })),
      })),
      imagingRequests: c.imagingRequests.map((r) => ({
        id: r.id, requestNo: r.requestNo, exam: r.exam.name, examCode: r.exam.code, priority: r.priority, status: r.status,
        price: num(r.price), requestedAt: r.requestedAt, clinicalInfo: r.clinicalInfo, preparation: r.exam.preparation,
        scheduledAt: r.scheduledAt,
        report: r.imagingReport?.isFinal
          ? { findings: r.imagingReport.findings, conclusion: r.imagingReport.conclusion, finalizedAt: r.imagingReport.finalizedAt }
          : null,
      })),
      addenda: c.addenda.map((a) => ({ id: a.id, author: drName(a.author), content: a.content, createdAt: a.createdAt })),
    };
  }

  // ------------------------------------------------------------------
  // Saisie pendant la consultation (médecin auteur, consultation en cours)
  // ------------------------------------------------------------------
  async update(id: string, dto: UpdateConsultationDto, user: AuthUser) {
    await this.editable(id, user);
    await this.prisma.withAudit((tx) => tx.consultation.update({ where: { id }, data: this.fields(dto) }));
    return this.findOne(id, user, 'Saisie de la consultation');
  }

  async addVitals(id: string, dto: CreateVitalsDto, user: AuthUser) {
    const c = await this.editable(id, user);
    return this.patients.addVitals(c.patientId, dto, user, id);
  }

  async addDiagnosis(id: string, dto: AddDiagnosisDto, user: AuthUser) {
    const c = await this.editable(id, user);
    const code = await this.prisma.icd10Code.findUnique({ where: { code: dto.icd10Code } });
    if (!code || !code.isActive) throw new BadRequestException(`Code CIM-10 « ${dto.icd10Code} » inconnu (recherchez-le avec GET /icd10)`);
    const existing = await this.prisma.consultationDiagnosis.findFirst({ where: { consultationId: id, icd10Code: dto.icd10Code } });
    if (existing) throw new ConflictException(`Le diagnostic ${dto.icd10Code} est déjà saisi`);
    const count = await this.prisma.consultationDiagnosis.count({ where: { consultationId: id } });
    const isPrimary = dto.isPrimary ?? count === 0;   // le premier diagnostic est principal par défaut

    await this.prisma.withAudit(async (tx) => {
      if (isPrimary) await tx.consultationDiagnosis.updateMany({ where: { consultationId: id, isPrimary: true }, data: { isPrimary: false } });
      await tx.consultationDiagnosis.create({
        data: { consultationId: id, patientId: c.patientId, icd10Code: dto.icd10Code, isPrimary, certainty: dto.certainty ?? 'confirmed', label: dto.label },
      });
    });
    return this.findOne(id, user, 'Saisie du diagnostic');
  }

  async removeDiagnosis(id: string, diagnosisId: string, user: AuthUser) {
    await this.editable(id, user);
    const d = await this.prisma.consultationDiagnosis.findFirst({ where: { id: diagnosisId, consultationId: id } });
    if (!d) throw new NotFoundException('Diagnostic introuvable dans cette consultation');
    await this.prisma.withAudit(async (tx) => {
      await tx.consultationDiagnosis.delete({ where: { id: diagnosisId } });
      if (d.isPrimary) {
        const next = await tx.consultationDiagnosis.findFirst({ where: { consultationId: id }, orderBy: { createdAt: 'asc' } });
        if (next) await tx.consultationDiagnosis.update({ where: { id: next.id }, data: { isPrimary: true } });
      }
    });
    return this.findOne(id, user, 'Saisie du diagnostic');
  }

  async prescribe(id: string, dto: Parameters<PrescriptionsService['createForConsultation']>[1], user: AuthUser) {
    return this.prescriptions.createForConsultation(id, dto, user);
  }

  // ------------------------------------------------------------------
  // Certificats
  // ------------------------------------------------------------------
  async addCertificate(id: string, dto: CreateCertificateDto, user: AuthUser) {
    const c = await this.editable(id, user, true);
    if (dto.certificateType === 'sick_leave' && !dto.restDays) throw new BadRequestException('Indiquez le nombre de jours d\'arrêt (« restDays »)');
    const from = dto.validFrom ?? localDate();
    const to = dto.restDays ? addDays(from, dto.restDays - 1) : null;
    const patient = await this.prisma.patient.findUniqueOrThrow({ where: { id: c.patientId } });
    const doctor = await this.prisma.staff.findUniqueOrThrow({ where: { id: c.staffId } });
    const who = `${patient.sex === 'F' ? 'Mme' : 'M.'} ${patient.lastName} ${patient.firstName}, né${patient.sex === 'F' ? 'e' : ''} le ${patient.dob.toISOString().slice(0, 10).split('-').reverse().join('/')}`;
    const fr = (d: string) => d.split('-').reverse().join('/');
    const content = dto.content ?? {
      sick_leave: `Je soussigné, ${drName(doctor)}, certifie avoir examiné ce jour ${who}, dont l'état de santé nécessite un arrêt de travail de ${dto.restDays} jour(s), du ${fr(from)} au ${fr(to ?? from)} inclus.`,
      fitness: `Je soussigné, ${drName(doctor)}, certifie avoir examiné ce jour ${who}, et n'avoir constaté aucune contre-indication apparente à l'exercice de son activité professionnelle.`,
      sport: `Je soussigné, ${drName(doctor)}, certifie avoir examiné ce jour ${who}, et n'avoir constaté aucune contre-indication apparente à la pratique du sport.`,
      school: `Je soussigné, ${drName(doctor)}, certifie avoir examiné ce jour ${who}${dto.restDays ? `, dont l'état de santé nécessite une éviction scolaire de ${dto.restDays} jour(s), du ${fr(from)} au ${fr(to ?? from)} inclus` : ', apte à la fréquentation scolaire'}.`,
      medical: `Je soussigné, ${drName(doctor)}, certifie avoir examiné ce jour ${who}.`,
      other: `Je soussigné, ${drName(doctor)}, certifie avoir examiné ce jour ${who}.`,
    }[dto.certificateType];

    const certId = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('CER') AS no`;
      const m = await tx.medicalCertificate.create({
        data: {
          certificateNo: no, patientId: c.patientId, consultationId: id, issuedBy: c.staffId, certificateType: dto.certificateType,
          content: `${content}\n\nCertificat établi à la demande de l'intéressé(e) et remis en main propre pour faire valoir ce que de droit.`,
          restDays: dto.restDays, validFrom: sqlDate(from), validTo: to ? sqlDate(to) : null,
        },
      });
      return m.id;
    });
    const m = await this.prisma.medicalCertificate.findUniqueOrThrow({ where: { id: certId } });
    return {
      id: m.id, certificateNo: m.certificateNo, title: CERT_FR[m.certificateType], content: m.content, restDays: m.restDays,
      validFrom: from, validTo: to, issuedAt: m.issuedAt, place: 'Antananarivo', date: formatFr(m.issuedAt),
    };
  }

  // ------------------------------------------------------------------
  // Demandes d'examens (traitées ensuite par le laboratoire et l'imagerie)
  // ------------------------------------------------------------------
  async requestLab(id: string, dto: CreateLabRequestDto, user: AuthUser) {
    const c = await this.editable(id, user, true);
    const codes = [...new Set(dto.testCodes.map((x) => x.trim().toUpperCase()))];
    const tests = await this.prisma.labTest.findMany({ where: { code: { in: codes }, isActive: true } });
    const unknown = codes.filter((x) => !tests.some((t) => t.code === x));
    if (unknown.length) throw new BadRequestException(`Analyse inconnue : ${unknown.join(', ')} (voir GET /lab-tests)`);
    const components = tests.filter((t) => t.parentTestId);
    if (components.length) {
      throw new BadRequestException(`${components.map((t) => t.code).join(', ')} : composant d'un bilan, demandez le bilan complet`);
    }
    const reqId = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('LAB') AS no`;
      const r = await tx.labRequest.create({
        data: {
          requestNo: no, facilityId: c.facilityId, patientId: c.patientId, requestedBy: c.staffId, consultationId: id,
          priority: dto.priority ?? 'routine', clinicalInfo: dto.clinicalInfo ?? c.reason,
          labRequestItems: { create: tests.map((t) => ({ testId: t.id, price: t.price })) },
        },
      });
      return r.id;
    });
    const r = await this.prisma.labRequest.findUniqueOrThrow({ where: { id: reqId }, include: { labRequestItems: { include: { test: true } } } });
    return {
      id: r.id, requestNo: r.requestNo, priority: r.priority, status: r.status, clinicalInfo: r.clinicalInfo,
      tests: r.labRequestItems.map((i) => ({ code: i.test.code, name: i.test.name, price: num(i.price) })),
      total: r.labRequestItems.reduce((s, i) => s + Number(i.price), 0),
    };
  }

  async requestImaging(id: string, dto: CreateImagingRequestDto, user: AuthUser) {
    const c = await this.editable(id, user, true);
    const exam = await this.prisma.imagingExam.findFirst({ where: { code: dto.examCode, isActive: true } });
    if (!exam) throw new BadRequestException(`Examen « ${dto.examCode} » inconnu (voir GET /imaging-exams)`);
    const reqId = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('IMG') AS no`;
      const r = await tx.imagingRequest.create({
        data: {
          requestNo: no, facilityId: c.facilityId, patientId: c.patientId, requestedBy: c.staffId, consultationId: id,
          examId: exam.id, priority: dto.priority ?? 'routine', clinicalInfo: dto.clinicalInfo ?? c.reason, price: exam.price,
        },
      });
      return r.id;
    });
    const r = await this.prisma.imagingRequest.findUniqueOrThrow({ where: { id: reqId } });
    return {
      id: r.id, requestNo: r.requestNo, exam: exam.name, examCode: exam.code, priority: r.priority, status: r.status,
      price: num(r.price), clinicalInfo: r.clinicalInfo, preparation: exam.preparation,
    };
  }

  // ------------------------------------------------------------------
  // Clôture, compléments, annulation
  // ------------------------------------------------------------------
  /**
   * Clôture : au moins un diagnostic est exigé. Le ticket de file d'attente
   * passe à « terminé » et le rendez-vous à « honoré ». Ensuite, la consultation
   * n'est plus modifiable (la base le garantit) : on ajoute des compléments.
   */
  async close(id: string, dto: CloseConsultationDto, user: AuthUser) {
    const c = await this.editable(id, user);
    const diagnoses = await this.prisma.consultationDiagnosis.count({ where: { consultationId: id } });
    if (diagnoses === 0) throw new BadRequestException('Saisissez au moins un diagnostic avant de clôturer la consultation');

    await this.prisma.withAudit(async (tx) => {
      await tx.consultation.update({ where: { id }, data: this.fields(dto) });
      await tx.consultation.update({ where: { id }, data: { status: 'closed', closedAt: new Date() } });
      await this.finishTicket(tx, c);
    });
    return this.findOne(id, user, 'Clôture de la consultation');
  }

  async addAddendum(id: string, dto: AddendumDto, user: AuthUser) {
    const doctor = await this.currentDoctor(user);
    const c = await this.prisma.consultation.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Consultation introuvable');
    if (c.status !== 'closed') throw new ConflictException('Les compléments s\'ajoutent après la clôture ; tant que la consultation est en cours, modifiez-la directement');
    await this.prisma.withAudit((tx) => tx.consultationAddendum.create({ data: { consultationId: id, authorId: doctor.id, content: dto.content } }));
    return this.findOne(id, user, 'Ajout d\'un complément');
  }

  async cancel(id: string, reason: string, user: AuthUser) {
    const c = await this.editable(id, user);
    const linked = await this.prisma.consultation.findUniqueOrThrow({
      where: { id },
      select: { _count: { select: { prescriptions: { where: { status: { not: 'cancelled' } } }, labRequests: true, imagingRequests: true, medicalCertificates: true } } },
    });
    const n = linked._count;
    if (n.prescriptions + n.labRequests + n.imagingRequests + n.medicalCertificates > 0) {
      throw new ConflictException('Cette consultation contient déjà des ordonnances, certificats ou demandes d\'examens : clôturez-la plutôt que de l\'annuler');
    }
    await this.prisma.withAudit(async (tx) => {
      await tx.consultation.update({
        where: { id },
        data: { status: 'cancelled', observations: `${c.observations ? `${c.observations}\n` : ''}[Annulée] ${reason}` },
      });
      if (c.queueTicketId) {
        const t = await tx.queueTicket.findUnique({ where: { id: c.queueTicketId } });
        // Le patient retourne en salle d'attente (consultation ouverte par erreur)
        if (t?.status === 'in_consultation') await tx.queueTicket.update({ where: { id: t.id }, data: { status: 'waiting', startedAt: null } });
      }
    });
    return this.findOne(id, user, 'Annulation de la consultation');
  }

  // ------------------------------------------------------------------
  private async currentDoctor(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche de praticien');
    const s = await this.prisma.staff.findFirst({
      where: { id: user.staffId, isActive: true, staffType: { in: ['doctor', 'midwife'] } }, include: { specialty: true },
    });
    if (!s) throw new ForbiddenException('Seul un médecin ou une sage-femme peut réaliser une consultation');
    return s;
  }

  /** Consultation modifiable par l'utilisateur ; « allowClosed » pour certificats et examens complémentaires. */
  private async editable(id: string, user: AuthUser, allowClosedSameDay = false) {
    const c = await this.prisma.consultation.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Consultation introuvable');
    if (c.staffId !== user.staffId) throw new ForbiddenException('Seul le médecin de la consultation peut la modifier');
    const sameDay = c.closedAt && localDate(c.closedAt) === localDate();
    if (c.status === 'cancelled') throw new ConflictException('Cette consultation est annulée');
    if (c.status === 'closed' && !(allowClosedSameDay && sameDay)) {
      throw new ConflictException('Consultation clôturée : ajoutez un complément (POST /consultations/{id}/addenda)');
    }
    return c;
  }

  private fields(dto: UpdateConsultationDto): Prisma.ConsultationUpdateInput {
    return {
      reason: dto.reason, historyOfIllness: dto.historyOfIllness, clinicalExam: dto.clinicalExam,
      structuredExam: dto.structuredExam as Prisma.InputJsonValue | undefined, observations: dto.observations,
      conclusion: dto.conclusion, followUpDate: dto.followUpDate ? sqlDate(dto.followUpDate) : undefined,
    };
  }

  private async finishTicket(tx: Tx, c: { queueTicketId: string | null; appointmentId: string | null }) {
    if (c.queueTicketId) {
      const t = await tx.queueTicket.findUnique({ where: { id: c.queueTicketId } });
      if (t && ['waiting', 'called', 'in_consultation'].includes(t.status)) {
        await tx.queueTicket.update({ where: { id: t.id }, data: { status: 'done', endedAt: new Date(), startedAt: t.startedAt ?? new Date() } });
      }
    }
    if (c.appointmentId) {
      const a = await tx.appointment.findUnique({ where: { id: c.appointmentId } });
      if (a && ['planned', 'confirmed', 'checked_in'].includes(a.status)) {
        await tx.appointment.update({ where: { id: a.id }, data: { status: 'completed' } });
      }
    }
  }
}
