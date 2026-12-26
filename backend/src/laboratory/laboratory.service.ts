import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { ageAt, paginate } from '../common/pagination.js';
import { addDays, localDateTime } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  CRITICAL_FLAGS, FLAG_FR, ageInDays, norm, numericFlag, parseNumber, pickReference, type RangeRow, type Reference,
} from './reference.js';
import type {
  CancelLabRequestDto, CollectSamplesDto, CorrectResultDto, EnterResultsDto, LabRequestsQueryDto, RejectSampleDto, ValidateResultsDto,
} from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const fmt = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 2 });
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) =>
  s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : null;

export const LAB_STATUS_FR: Record<string, string> = {
  requested: 'Demandée (à prélever)', sample_collected: 'Prélevée', in_progress: 'En cours d\'analyse',
  partially_validated: 'Partiellement validée', validated: 'Validée', cancelled: 'Annulée',
};
export const PRIORITY_FR: Record<string, string> = { routine: 'Normale', urgent: 'Urgente', stat: 'Immédiate' };
export const SPECIMEN_FR: Record<string, string> = {
  blood: 'Sang total', serum: 'Sérum', plasma: 'Plasma', urine: 'Urines', stool: 'Selles', csf: 'LCR',
  swab: 'Écouvillon', sputum: 'Crachats', tissue: 'Tissu', other: 'Autre',
};
const SAMPLE_FR: Record<string, string> = { collected: 'Prélevé', received: 'Réceptionné au laboratoire', rejected: 'Rejeté', consumed: 'Utilisé' };
const RESULT_FR: Record<string, string> = { entered: 'Saisi (à valider)', validated: 'Validé', corrected: 'Remplacé par une correction', cancelled: 'Annulé' };

const testInclude = {
  referenceRanges: true,
  labTestsAsParentTest: { where: { isActive: true }, include: { referenceRanges: true }, orderBy: { displayOrder: 'asc' } },
} satisfies Prisma.LabTestInclude;

const requestInclude = {
  patient: true,
  requestedByStaff: true,
  labSamples: { include: { collectedByStaff: true, receivedByStaff: true }, orderBy: { collectedAt: 'asc' } },
  labRequestItems: {
    include: {
      test: { include: testInclude },
      labResults: { include: { enteredByStaff: true, validatedByStaff: true }, orderBy: { enteredAt: 'asc' } },
    },
  },
} satisfies Prisma.LabRequestInclude;

type FullRequest = Prisma.LabRequestGetPayload<{ include: typeof requestInclude }>;
type FullItem = FullRequest['labRequestItems'][number];
type TestRow = { id: string; code: string; name: string; unit: string | null; resultKind: string; allowedValues: string[]; specimenType: string; referenceRanges: RangeRow[] };

/** Analyses attendues pour une ligne : les composants d'un bilan, sinon l'analyse elle-même. */
const expectedTests = (item: FullItem): TestRow[] =>
  (item.test.labTestsAsParentTest.length ? item.test.labTestsAsParentTest : [item.test]) as TestRow[];

@Injectable()
export class LaboratoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------------
  // Listes de travail
  // ------------------------------------------------------------------
  async list(q: LabRequestsQueryDto, user: AuthUser) {
    const pendingOnly = !q.status && !q.stage && q.pending !== false;
    const stage: Prisma.LabRequestWhereInput =
      q.stage === 'to_collect' ? { status: 'requested' }
      : q.stage === 'to_receive' ? { labSamples: { some: { status: 'collected' } } }
      : q.stage === 'to_enter' ? { status: { in: ['sample_collected', 'in_progress', 'partially_validated'] }, labSamples: { some: { status: 'received' } } }
      : q.stage === 'to_validate' ? { labRequestItems: { some: { labResults: { some: { status: 'entered' } } } } }
      : {};
    const where: Prisma.LabRequestWhereInput = {
      AND: [
        stage,
        q.status ? { status: q.status } : pendingOnly || q.stage ? { status: { notIn: ['validated', 'cancelled'] } } : {},
        q.patientId ? { patientId: q.patientId } : {},
        q.priority ? { priority: q.priority } : {},
        q.mine ? { requestedBy: user.staffId ?? '00000000-0000-0000-0000-000000000000' } : {},
        {
          requestedAt: {
            ...(q.from ? { gte: localDateTime(q.from, '00:00') } : {}),
            ...(q.to ? { lt: localDateTime(addDays(q.to, 1), '00:00') } : {}),
          },
        },
      ],
    };
    const worklist = pendingOnly || !!q.stage;
    const [rows, total] = await Promise.all([
      this.prisma.labRequest.findMany({
        where, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
        orderBy: worklist ? [{ priority: 'desc' }, { requestedAt: 'asc' }] : [{ requestedAt: 'desc' }],
        include: {
          patient: true, requestedByStaff: true, labSamples: { orderBy: { collectedAt: 'asc' } },
          labRequestItems: { include: { test: true, labResults: { where: { status: { in: ['entered', 'validated'] } }, select: { status: true, flag: true } } } },
        },
      }),
      this.prisma.labRequest.count({ where }),
    ]);
    const now = Date.now();
    return paginate(
      rows.map((r) => {
        const results = r.labRequestItems.flatMap((i) => i.labResults);
        const hours = Math.max(0, ...r.labRequestItems.map((i) => i.test.turnaroundHours ?? 0));
        const dueAt = hours ? new Date(r.requestedAt.getTime() + hours * 3_600_000) : null;
        const open = !['validated', 'cancelled'].includes(r.status);
        return {
          id: r.id, requestNo: r.requestNo, requestedAt: r.requestedAt, completedAt: r.completedAt,
          priority: r.priority, priorityLabel: PRIORITY_FR[r.priority], status: r.status, statusLabel: LAB_STATUS_FR[r.status],
          patient: { id: r.patient.id, patientNo: r.patient.patientNo, name: `${r.patient.lastName} ${r.patient.firstName}`, age: ageAt(r.patient.dob), sex: r.patient.sex },
          prescriber: staffName(r.requestedByStaff),
          tests: r.labRequestItems.map((i) => i.test.code),
          samples: r.labSamples.map((s) => ({ barcode: s.barcode, specimenType: s.specimenType, status: s.status, statusLabel: SAMPLE_FR[s.status] })),
          resultsToValidate: results.filter((x) => x.status === 'entered').length,
          criticalResults: results.filter((x) => x.flag && CRITICAL_FLAGS.includes(x.flag)).length,
          waitingMinutes: open ? Math.round((now - r.requestedAt.getTime()) / 60_000) : null,
          dueAt, overdue: open && !!dueAt && now > dueAt.getTime(),
        };
      }),
      total, q,
    );
  }

  /** Détail d'une demande. Les résultats non validés ne sont montrés qu'au personnel du laboratoire. */
  async findOne(id: string, user: AuthUser, purpose?: string) {
    const r = await this.load(id);
    await this.audit.log({ action: 'read', entity: 'lab_requests', entityId: id, patientId: r.patientId, purpose: purpose ?? 'Non précisée' });
    return this.map(r, user);
  }

  /** Évolution d'une analyse pour un patient (résultats validés, du plus ancien au plus récent). */
  async patientHistory(patientId: string, testCode: string) {
    const patient = await this.prisma.patient.findFirst({ where: { id: patientId, deletedAt: null } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    const test = await this.prisma.labTest.findUnique({ where: { code: testCode } });
    if (!test) throw new NotFoundException(`Analyse « ${testCode} » inconnue (voir GET /lab-tests)`);
    const rows = await this.prisma.labResult.findMany({
      where: { patientId, testId: test.id, status: 'validated' },
      include: { sample: true, requestItem: { include: { request: true } } },
      orderBy: { enteredAt: 'asc' },
    });
    await this.audit.log({ action: 'read', entity: 'lab_results', entityId: patientId, patientId, purpose: `Évolution ${test.code}` });
    return {
      patient: { id: patient.id, patientNo: patient.patientNo, name: `${patient.lastName} ${patient.firstName}` },
      test: { code: test.code, name: test.name, unit: test.unit, kind: test.resultKind },
      points: rows.map((x) => ({
        date: x.sample?.collectedAt ?? x.enteredAt, requestNo: x.requestItem.request.requestNo,
        value: x.valueNumeric != null ? num(x.valueNumeric) : x.valueText, flag: x.flag, flagLabel: x.flag ? FLAG_FR[x.flag] : null,
        reference: x.refText,
      })),
    };
  }

  // ------------------------------------------------------------------
  // Prélèvements
  // ------------------------------------------------------------------
  /** Enregistre les prélèvements et renvoie les étiquettes à imprimer (code-barres). */
  async collect(id: string, dto: CollectSamplesDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const r = await this.load(id);
    this.ensureOpen(r);
    const needed = [...new Set(r.labRequestItems.filter((i) => !['validated', 'cancelled'].includes(i.status)).map((i) => i.test.specimenType))];
    const active = (t: string) => r.labSamples.some((s) => s.specimenType === t && ['collected', 'received'].includes(s.status));
    let types: string[];
    if (dto.specimenTypes?.length) {
      types = [...new Set(dto.specimenTypes)];
      const useless = types.filter((t) => !needed.includes(t as never));
      if (useless.length) {
        throw new BadRequestException(`Prélèvement inutile pour cette demande : ${useless.map((t) => SPECIMEN_FR[t]).join(', ')} (attendu : ${needed.map((t) => SPECIMEN_FR[t]).join(', ')})`);
      }
      const dup = types.filter(active);
      if (dup.length) throw new ConflictException(`Un échantillon ${dup.map((t) => SPECIMEN_FR[t]).join(', ')} est déjà en cours pour cette demande`);
    } else {
      types = needed.filter((t) => !active(t));
      if (!types.length) throw new ConflictException('Tous les prélèvements de cette demande sont déjà enregistrés');
    }

    const created = await this.prisma.withAudit(async (tx) => {
      const out = [];
      for (const t of types) {
        const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('ECH') AS no`;
        out.push(await tx.labSample.create({ data: { requestId: id, barcode: no, specimenType: t as never, collectedBy: staff.id } }));
      }
      await this.recompute(tx, id);
      return out;
    });
    return {
      requestId: id, requestNo: r.requestNo,
      labels: created.map((s) => ({
        sampleId: s.id, barcode: s.barcode, specimenType: s.specimenType, specimen: SPECIMEN_FR[s.specimenType],
        patient: `${r.patient.lastName} ${r.patient.firstName}`, patientNo: r.patient.patientNo,
        age: ageAt(r.patient.dob), sex: r.patient.sex, priority: PRIORITY_FR[r.priority],
        tests: r.labRequestItems.filter((i) => i.test.specimenType === s.specimenType).map((i) => i.test.code),
        collectedAt: s.collectedAt, collectedBy: staffName(staff),
      })),
    };
  }

  async receive(sampleId: string, user: AuthUser) {
    const staff = await this.staffOf(user);
    const s = await this.sample(sampleId);
    if (s.status !== 'collected') throw new ConflictException(`Échantillon ${s.barcode} : ${SAMPLE_FR[s.status].toLowerCase()}, il ne peut pas être réceptionné`);
    await this.prisma.withAudit(async (tx) => {
      await tx.labSample.update({ where: { id: sampleId }, data: { status: 'received', receivedAt: new Date(), receivedBy: staff.id } });
      await this.recompute(tx, s.requestId);
    });
    return this.findOne(s.requestId, user, 'Réception d\'un échantillon');
  }

  /** Échantillon non conforme : les résultats saisis dessus sont annulés, un nouveau prélèvement est nécessaire. */
  async reject(sampleId: string, dto: RejectSampleDto, user: AuthUser) {
    await this.staffOf(user);
    const s = await this.sample(sampleId);
    if (!['collected', 'received'].includes(s.status)) throw new ConflictException(`Échantillon ${s.barcode} : ${SAMPLE_FR[s.status].toLowerCase()}`);
    const validated = await this.prisma.labResult.count({ where: { sampleId, status: 'validated' } });
    if (validated) throw new ConflictException('Des résultats validés proviennent de cet échantillon : corrigez-les plutôt que de rejeter l\'échantillon');
    await this.prisma.withAudit(async (tx) => {
      await tx.labSample.update({ where: { id: sampleId }, data: { status: 'rejected', rejectionReason: dto.reason } });
      await tx.labResult.updateMany({ where: { sampleId, status: 'entered' }, data: { status: 'cancelled' } });
      await this.recompute(tx, s.requestId);
    });
    return this.findOne(s.requestId, user, 'Rejet d\'un échantillon');
  }

  // ------------------------------------------------------------------
  // Résultats
  // ------------------------------------------------------------------
  /**
   * Saisie (ou nouvelle saisie avant validation). Les normes du patient (sexe, âge)
   * sont recopiées sur le résultat, et l'alerte est calculée.
   */
  async enterResults(id: string, dto: EnterResultsDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const r = await this.load(id);
    this.ensureOpen(r);
    const codes = dto.results.map((x) => x.testCode);
    const dup = codes.filter((c, i) => codes.indexOf(c) !== i);
    if (dup.length) throw new BadRequestException(`Analyse saisie deux fois : ${[...new Set(dup)].join(', ')}`);

    const index = new Map<string, { item: FullItem; test: TestRow }>();
    for (const item of r.labRequestItems) if (item.status !== 'cancelled') for (const t of expectedTests(item)) index.set(t.code, { item, test: t });

    const plan = dto.results.map((e) => {
      const target = index.get(e.testCode);
      if (!target) {
        const panel = r.labRequestItems.find((i) => i.test.code === e.testCode && i.test.labTestsAsParentTest.length);
        throw new BadRequestException(panel
          ? `${e.testCode} est un bilan : saisissez ses composants (${panel.test.labTestsAsParentTest.map((t) => t.code).join(', ')})`
          : `L'analyse ${e.testCode} ne fait pas partie de la demande ${r.requestNo} (analyses attendues : ${[...index.keys()].join(', ')})`);
      }
      const { item, test } = target;
      const current = item.labResults.find((x) => x.testId === test.id && ['entered', 'validated'].includes(x.status));
      if (current?.status === 'validated') {
        throw new ConflictException(`${test.code} est déjà validé : utilisez la correction (POST /lab/results/${current.id}/correct)`);
      }
      const sample = [...r.labSamples].reverse().find((s) => s.status === 'received' && s.specimenType === test.specimenType);
      if (!sample) {
        throw new ConflictException(`Aucun échantillon « ${SPECIMEN_FR[test.specimenType]} » réceptionné pour ${test.code} : enregistrez le prélèvement puis sa réception`);
      }
      const value = this.interpret(test, e.value, e.abnormal, r.patient, sample.collectedAt);
      return { item, test, current, sample, value, comment: e.comment };
    });

    await this.prisma.withAudit(async (tx) => {
      for (const p of plan) {
        const data = {
          ...p.value.data, comment: p.comment ?? null, sampleId: p.sample.id, enteredBy: staff.id, enteredAt: new Date(),
        };
        if (p.current) await tx.labResult.update({ where: { id: p.current.id }, data });
        else await tx.labResult.create({ data: { ...data, requestItemId: p.item.id, testId: p.test.id, patientId: r.patientId } });
      }
      await this.recompute(tx, id);
    });
    const detail = await this.findOne(id, user, 'Saisie de résultats');
    return {
      ...detail,
      entered: plan.length,
      alerts: plan.filter((p) => p.value.data.flag && p.value.data.flag !== 'normal').map((p) => ({
        testCode: p.test.code, test: p.test.name, value: p.value.display, flag: p.value.data.flag, flagLabel: FLAG_FR[p.value.data.flag!],
        isCritical: CRITICAL_FLAGS.includes(p.value.data.flag!),
      })),
    };
  }

  /**
   * Validation biologique. Par défaut, le validateur doit être différent de la
   * personne qui a saisi (paramètre « lab.validator_must_differ »).
   * Résultat critique : alerte immédiate au médecin prescripteur.
   * Demande entièrement validée : SMS au patient (s'il l'accepte).
   */
  async validate(id: string, dto: ValidateResultsDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const r = await this.load(id);
    if (r.status === 'cancelled') throw new ConflictException('Cette demande est annulée');
    const entered = r.labRequestItems.flatMap((i) => i.labResults.filter((x) => x.status === 'entered').map((x) => ({ x, item: i })));
    let selected = entered;
    if (dto.resultIds?.length) {
      const unknown = dto.resultIds.filter((rid) => !entered.some((e) => e.x.id === rid));
      if (unknown.length) throw new BadRequestException(`Résultat introuvable ou déjà validé : ${unknown.join(', ')}`);
      selected = entered.filter((e) => dto.resultIds!.includes(e.x.id));
    }
    if (!selected.length) throw new ConflictException('Aucun résultat à valider dans cette demande');

    const testOf = (testId: string) => r.labRequestItems.flatMap(expectedTests).find((t) => t.id === testId)!;
    if (await this.validatorMustDiffer(r.facilityId)) {
      const own = selected.filter((e) => e.x.enteredBy === staff.id);
      if (own.length) {
        throw new ForbiddenException({
          code: 'SAME_VALIDATOR',
          message: `Vous avez saisi ${own.map((e) => testOf(e.x.testId).code).join(', ')} : la validation doit être faite par une autre personne`,
        });
      }
    }

    const critical = selected.filter((e) => e.x.flag && CRITICAL_FLAGS.includes(e.x.flag));
    const patientName = `${r.patient.lastName} ${r.patient.firstName}`;
    const describe = (e: (typeof selected)[number]) => {
      const t = testOf(e.x.testId);
      const v = e.x.valueNumeric != null ? `${fmt(Number(e.x.valueNumeric))}${e.x.unit ? ` ${e.x.unit}` : ''}` : e.x.valueText;
      return `${t.name} : ${v} (${FLAG_FR[e.x.flag!] ?? 'sans norme'}${e.x.refText ? `, normes ${e.x.refText}` : ''})`;
    };

    const status = await this.prisma.withAudit(async (tx) => {
      const now = new Date();
      await tx.labResult.updateMany({ where: { id: { in: selected.map((e) => e.x.id) } }, data: { status: 'validated', validatedBy: staff.id, validatedAt: now } });
      if (critical.length) {
        await this.notifications.notifyStaff(
          tx, r.requestedBy, `RÉSULTAT CRITIQUE : ${patientName}`,
          `Demande ${r.requestNo}. ${critical.map(describe).join(' ; ')}. Validé par ${staffName(staff)}.`,
          { type: 'lab_request', id: r.id, patientId: r.patientId },
        );
        await tx.labResult.updateMany({ where: { id: { in: critical.map((e) => e.x.id) } }, data: { prescriberNotifiedAt: now } });
      }
      const st = await this.recompute(tx, id);
      if (st === 'validated' && r.status !== 'validated') {
        await this.notifications.notifyStaff(tx, r.requestedBy, `Résultats disponibles : ${patientName}`, `Demande ${r.requestNo} entièrement validée.`,
          { type: 'lab_request', id: r.id, patientId: r.patientId });
        await this.notifications.queuePatientSms(tx, r.patientId, 'LAB_RESULT_READY', { 'request.no': r.requestNo }, { type: 'lab_request', id: r.id }, { once: true });
      }
      return st;
    });
    const detail = await this.findOne(id, user, 'Validation biologique');
    return {
      ...detail,
      validated: selected.length,
      criticalAlerts: critical.map((e) => ({ testCode: testOf(e.x.testId).code, message: describe(e), prescriberNotified: true })),
      completed: status === 'validated',
    };
  }

  /**
   * Correction d'un résultat déjà validé : l'ancien est conservé (« remplacé »),
   * le nouveau doit être validé à nouveau ; le prescripteur est prévenu.
   */
  async correct(resultId: string, dto: CorrectResultDto, user: AuthUser) {
    const staff = await this.staffOf(user);
    const old = await this.prisma.labResult.findUnique({
      where: { id: resultId },
      include: { test: { include: testInclude }, sample: true, patient: true, requestItem: { include: { request: true } } },
    });
    if (!old) throw new NotFoundException('Résultat introuvable');
    if (old.status !== 'validated') {
      throw new ConflictException(old.status === 'entered'
        ? 'Ce résultat n\'est pas encore validé : saisissez simplement la nouvelle valeur (POST /lab/requests/{id}/results)'
        : 'Ce résultat a déjà été remplacé ou annulé');
    }
    const req = old.requestItem.request;
    const value = this.interpret(old.test as unknown as TestRow, dto.value, undefined, old.patient, old.sample?.collectedAt ?? old.enteredAt);
    await this.prisma.withAudit(async (tx) => {
      await tx.labResult.update({ where: { id: old.id }, data: { status: 'corrected' } });
      await tx.labResult.create({
        data: {
          ...value.data, requestItemId: old.requestItemId, testId: old.testId, patientId: old.patientId, sampleId: old.sampleId,
          enteredBy: staff.id, replacesId: old.id, comment: `Correction : ${dto.reason}`,
        },
      });
      await this.recompute(tx, req.id);
      const before = old.valueNumeric != null ? `${fmt(Number(old.valueNumeric))}${old.unit ? ` ${old.unit}` : ''}` : old.valueText;
      await this.notifications.notifyStaff(
        tx, req.requestedBy, `Résultat corrigé : ${old.patient.lastName} ${old.patient.firstName}`,
        `Demande ${req.requestNo}, ${old.test.name} : ${before} → ${value.display} (en attente de validation). Motif : ${dto.reason}`,
        { type: 'lab_request', id: req.id, patientId: old.patientId },
      );
    });
    return this.findOne(req.id, user, 'Correction d\'un résultat');
  }

  async cancel(id: string, dto: CancelLabRequestDto, user: AuthUser) {
    const r = await this.load(id);
    const labStaff = user.permissions.includes('lab:enter_results');
    if (r.requestedBy !== user.staffId && !labStaff) throw new ForbiddenException('Seuls le prescripteur et le laboratoire peuvent annuler cette demande');
    if (r.status === 'cancelled') throw new ConflictException('Cette demande est déjà annulée');
    if (r.labRequestItems.some((i) => i.labResults.some((x) => x.status === 'validated'))) {
      throw new ConflictException('Des résultats sont déjà validés : la demande ne peut plus être annulée');
    }
    await this.prisma.withAudit(async (tx) => {
      await tx.labRequest.update({ where: { id }, data: { status: 'cancelled', cancelledReason: dto.reason } });
      await tx.labRequestItem.updateMany({ where: { requestId: id }, data: { status: 'cancelled' } });
      await tx.labResult.updateMany({ where: { requestItem: { requestId: id }, status: 'entered' }, data: { status: 'cancelled' } });
    });
    return this.findOne(id, user, 'Annulation de la demande');
  }

  // ------------------------------------------------------------------
  // Outils internes
  // ------------------------------------------------------------------
  /** Contrôle et interprétation d'une valeur selon le type d'analyse. */
  private interpret(test: TestRow, raw: number | string, abnormal: boolean | undefined, patient: { sex: string; dob: Date }, at: Date) {
    const ref: Reference | null = pickReference(test.referenceRanges, patient.sex, ageInDays(patient.dob, at), test.unit);
    const base = { unit: test.unit, refLow: ref?.low ?? null, refHigh: ref?.high ?? null, refText: ref?.label ?? null };
    if (test.resultKind === 'numeric') {
      const v = parseNumber(raw);
      if (v == null) throw new BadRequestException(`${test.code} (${test.name}) : valeur chiffrée attendue, reçu « ${raw} »`);
      if (v < 0) throw new BadRequestException(`${test.code} : une valeur négative n'est pas possible`);
      const flag = numericFlag(v, ref) as never;
      return { data: { ...base, valueNumeric: v, valueText: null, flag }, display: `${fmt(v)}${test.unit ? ` ${test.unit}` : ''}` };
    }
    const text = String(raw).trim();
    if (test.resultKind === 'choice') {
      const match = test.allowedValues.find((a) => norm(a) === norm(text));
      if (!match) throw new BadRequestException(`${test.code} : valeur possible ${test.allowedValues.map((a) => `« ${a} »`).join(' ou ')}`);
      const flag = (ref?.text ? (norm(match) === norm(ref.text) ? 'normal' : 'abnormal') : null) as never;
      return { data: { ...base, valueNumeric: null, valueText: match, flag }, display: match };
    }
    const flag = (abnormal === true ? 'abnormal' : abnormal === false ? 'normal' : null) as never;
    return { data: { ...base, valueNumeric: null, valueText: text, flag }, display: text };
  }

  /** Recalcule le statut de chaque analyse et de la demande. */
  private async recompute(tx: Tx, requestId: string): Promise<string> {
    const r = await tx.labRequest.findUniqueOrThrow({
      where: { id: requestId },
      include: {
        labSamples: true,
        labRequestItems: { include: { test: { include: { labTestsAsParentTest: { where: { isActive: true } } } }, labResults: { where: { status: { in: ['entered', 'validated'] } } } } },
      },
    });
    if (r.status === 'cancelled') return r.status;
    const active = (t: string, st: string[]) => r.labSamples.some((s) => s.specimenType === t && st.includes(s.status));
    const states: string[] = [];
    for (const item of r.labRequestItems) {
      if (item.status === 'cancelled') continue;
      const expected = item.test.labTestsAsParentTest.length ? item.test.labTestsAsParentTest.map((t) => t.id) : [item.testId];
      const validated = expected.every((t) => item.labResults.some((x) => x.testId === t && x.status === 'validated'));
      const st = validated ? 'validated'
        : item.labResults.length ? 'in_progress'
        : active(item.test.specimenType, ['collected', 'received']) ? 'sample_collected'
        : 'requested';
      if (st !== item.status) await tx.labRequestItem.update({ where: { id: item.id }, data: { status: st as never } });
      states.push(st);
    }
    const anyReceived = r.labSamples.some((s) => s.status === 'received');
    const status = states.length && states.every((s) => s === 'validated') ? 'validated'
      : states.includes('validated') ? 'partially_validated'
      : states.includes('in_progress') || anyReceived ? 'in_progress'
      : states.includes('sample_collected') ? 'sample_collected'
      : 'requested';
    const completedAt = status === 'validated' ? (r.completedAt ?? new Date()) : null;
    if (status !== r.status || +(completedAt ?? 0) !== +(r.completedAt ?? 0)) {
      await tx.labRequest.update({ where: { id: requestId }, data: { status: status as never, completedAt } });
    }
    return status;
  }

  private map(r: FullRequest, user: AuthUser) {
    const seeDrafts = user.permissions.includes('lab:enter_results') || user.permissions.includes('lab:validate');
    const ageDays = ageInDays(r.patient.dob, new Date());
    let expected = 0, entered = 0, validated = 0, critical = 0;
    const items = [...r.labRequestItems].sort((a, b) => a.test.displayOrder - b.test.displayOrder).map((item) => ({
      id: item.id, code: item.test.code, name: item.test.name, status: item.status, statusLabel: LAB_STATUS_FR[item.status],
      price: num(item.price), specimenType: item.test.specimenType, isPanel: item.test.labTestsAsParentTest.length > 0,
      results: expectedTests(item).map((t) => {
        expected++;
        const all = item.labResults.filter((x) => x.testId === t.id);
        const cur = all.find((x) => ['entered', 'validated'].includes(x.status));
        if (cur?.status === 'entered') entered++;
        if (cur?.status === 'validated') validated++;
        const visible = cur && (cur.status === 'validated' || seeDrafts) ? cur : null;
        if (visible?.flag && CRITICAL_FLAGS.includes(visible.flag)) critical++;
        const ref = pickReference(t.referenceRanges, r.patient.sex, ageDays, t.unit);
        const show = (x: (typeof all)[number]) => ({
          id: x.id, value: x.valueNumeric != null ? num(x.valueNumeric) : x.valueText, unit: x.unit,
          flag: x.flag, flagLabel: x.flag ? FLAG_FR[x.flag] : null, isCritical: !!x.flag && CRITICAL_FLAGS.includes(x.flag),
          reference: x.refText, status: x.status, statusLabel: RESULT_FR[x.status], comment: x.comment,
          enteredBy: staffName(x.enteredByStaff), enteredAt: x.enteredAt,
          validatedBy: staffName(x.validatedByStaff), validatedAt: x.validatedAt, replacesId: x.replacesId,
        });
        return {
          testId: t.id, code: t.code, name: t.name, unit: t.unit, kind: t.resultKind, allowedValues: t.allowedValues.length ? t.allowedValues : null,
          reference: ref?.label ?? null,
          result: visible ? show(visible) : null,
          pending: !!cur && !visible,
          history: seeDrafts ? all.filter((x) => x.status === 'corrected').map(show) : [],
        };
      }),
    }));
    return {
      id: r.id, requestNo: r.requestNo, status: r.status, statusLabel: LAB_STATUS_FR[r.status],
      priority: r.priority, priorityLabel: PRIORITY_FR[r.priority], requestedAt: r.requestedAt, completedAt: r.completedAt,
      clinicalInfo: r.clinicalInfo, cancelledReason: r.cancelledReason, consultationId: r.consultationId,
      prescriber: { id: r.requestedBy, name: staffName(r.requestedByStaff) },
      patient: { id: r.patient.id, patientNo: r.patient.patientNo, name: `${r.patient.lastName} ${r.patient.firstName}`, age: ageAt(r.patient.dob), sex: r.patient.sex },
      samples: r.labSamples.map((s) => ({
        id: s.id, barcode: s.barcode, specimenType: s.specimenType, specimen: SPECIMEN_FR[s.specimenType], status: s.status, statusLabel: SAMPLE_FR[s.status],
        collectedAt: s.collectedAt, collectedBy: staffName(s.collectedByStaff), receivedAt: s.receivedAt, receivedBy: staffName(s.receivedByStaff),
        rejectionReason: s.rejectionReason,
      })),
      items,
      summary: { expected, entered, validated, critical, total: items.reduce((s, i) => s + (i.price ?? 0), 0) },
    };
  }

  private async load(id: string): Promise<FullRequest> {
    const r = await this.prisma.labRequest.findUnique({ where: { id }, include: requestInclude });
    if (!r) throw new NotFoundException('Demande d\'analyses introuvable');
    return r;
  }

  private async sample(id: string) {
    const s = await this.prisma.labSample.findUnique({ where: { id }, include: { request: true } });
    if (!s) throw new NotFoundException('Échantillon introuvable');
    if (s.request.status === 'cancelled') throw new ConflictException('La demande de cet échantillon est annulée');
    return s;
  }

  private ensureOpen(r: FullRequest) {
    if (r.status === 'cancelled') throw new ConflictException(`La demande ${r.requestNo} est annulée`);
    if (r.status === 'validated') throw new ConflictException(`La demande ${r.requestNo} est entièrement validée`);
  }

  private async staffOf(user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s;
  }

  /** Paramètre « lab.validator_must_differ » (oui par défaut). */
  private async validatorMustDiffer(facilityId: string): Promise<boolean> {
    const rows = await this.prisma.setting.findMany({ where: { key: 'lab.validator_must_differ', OR: [{ facilityId }, { facilityId: null }] } });
    const s = rows.find((x) => x.facilityId === facilityId) ?? rows[0];
    return s ? s.value !== false : true;
  }
}
