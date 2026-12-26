import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { paginate } from '../common/pagination.js';
import { addDays, localDate, localDateTime } from '../common/time.js';
import { Prisma } from '../generated/prisma/client.js';
import { toCsv, toXlsx, type Sheet } from '../reports/spreadsheet.js';
import { TZ } from '../reports/period.js';
import type { AuditExportQueryDto, AuditQueryDto, PeriodDto } from './dto.js';

export const ACTION_FR: Record<string, string> = {
  create: 'Création', read: 'Consultation', update: 'Modification', delete: 'Suppression', export: 'Export', print: 'Impression',
  login: 'Connexion', logout: 'Déconnexion', login_failed: 'Échec de connexion', permission_denied: 'Accès refusé',
};
export const ENTITY_FR: Record<string, string> = {
  patients: 'Patient', allergies: 'Allergie', medical_history: 'Antécédent', medical_records: 'Dossier médical', patient_consents: 'Consentement',
  appointments: 'Rendez-vous', queue_tickets: 'Ticket de file d\'attente', consultations: 'Consultation', consultation_diagnoses: 'Diagnostic',
  consultation_addenda: 'Complément de consultation', prescriptions: 'Ordonnance', prescription_lines: 'Ligne d\'ordonnance', medical_certificates: 'Certificat',
  lab_requests: 'Demande d\'analyses', lab_request_items: 'Analyse demandée', lab_samples: 'Échantillon', lab_results: 'Résultat d\'analyse',
  imaging_requests: 'Demande d\'imagerie', imaging_reports: 'Compte rendu d\'imagerie', dispensations: 'Délivrance', dispensation_lines: 'Ligne de délivrance',
  stock_batches: 'Lot de médicament', drugs: 'Médicament', invoices: 'Facture', invoice_lines: 'Ligne de facture', payments: 'Paiement', refunds: 'Remboursement',
  cash_sessions: 'Caisse', stays: 'Séjour', bed_assignments: 'Lit attribué', beds: 'Lit', rooms: 'Chambre', care_plan_items: 'Soin planifié', nursing_acts: 'Soin réalisé',
  nursing_notes: 'Transmission', medication_administrations: 'Prise de médicament', users: 'Compte', user_roles: 'Rôle d\'un compte', role_permissions: 'Permission d\'un rôle',
  roles: 'Rôle', settings: 'Réglage', staff: 'Fiche du personnel', insurers: 'Assurance', medical_acts: 'Tarif d\'acte', lab_tests: 'Analyse (catalogue)',
  imaging_exams: 'Examen d\'imagerie (catalogue)', staff_schedules: 'Horaire', staff_absences: 'Absence', route: 'Page de l\'API', audit_logs: 'Journal d\'audit',
};
/** Champs jamais affichés, même s'ils figurent dans une ancienne trace. */
const SECRET = /password|refresh_token|mfa_secret|token_hash|secret/i;
/** Champs techniques sans intérêt pour un lecteur humain. */
const NOISE = new Set(['updated_at', 'created_at']);

type Json = Record<string, unknown> | null;
const mask = (o: Json): Json => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SECRET.test(k) ? '***' : v])) : null);

/** Lecture du journal d'audit (lui-même non modifiable). Chaque consultation du journal est elle-même tracée. */
@Injectable()
export class AuditQueryService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  async list(q: AuditQueryDto) {
    const { where, label } = await this.where(q);
    const [rows, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: { occurredAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.auditLog.count({ where }),
    ]);
    await this.audit.log({ action: 'read', entity: 'audit_logs', purpose: `Recherche : ${label}`.slice(0, 255) });
    return paginate(await this.decorate(rows), total, q);
  }

  async findOne(id: string) {
    if (!/^\d{1,19}$/.test(id)) throw new BadRequestException('Identifiant de trace invalide');
    const r = await this.prisma.auditLog.findFirst({ where: { id: BigInt(id) } });
    if (!r) throw new NotFoundException('Trace introuvable');
    await this.audit.log({ action: 'read', entity: 'audit_logs', entityId: id, purpose: 'Détail d\'une trace' });
    const [row] = await this.decorate([r]);
    return { ...row, oldValues: mask(r.oldValues as Json), newValues: mask(r.newValues as Json), userAgent: r.userAgent };
  }

  /** Qui a consulté ou modifié le dossier d'un patient, et pourquoi. */
  async patientAccess(patientId: string, p: PeriodDto) {
    const patient = await this.prisma.patient.findUnique({ where: { id: patientId } });
    if (!patient) throw new NotFoundException('Patient introuvable');
    const { start, end, from, to } = this.period(p.from, p.to, 90);
    const rows = await this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT a.user_id, u.email, concat_ws(' ', s.title, s.last_name, s.first_name) AS name,
             string_agg(DISTINCT r.code, ', ') AS roles,
             count(*) FILTER (WHERE a.action = 'read')::int AS reads,
             count(*) FILTER (WHERE a.action IN ('create','update','delete'))::int AS changes,
             count(*) FILTER (WHERE a.action IN ('export','print'))::int AS exports,
             min(a.occurred_at) AS first_at, max(a.occurred_at) AS last_at
      FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id LEFT JOIN staff s ON s.user_id = a.user_id
      LEFT JOIN user_roles ur ON ur.user_id = a.user_id LEFT JOIN roles r ON r.id = ur.role_id
      WHERE a.patient_id = ${patientId}::uuid AND a.occurred_at >= ${start} AND a.occurred_at < ${end}
      GROUP BY a.user_id, u.email, s.title, s.last_name, s.first_name ORDER BY max(a.occurred_at) DESC`);
    // finalités déclarées, les plus récentes d'abord (10 au plus par personne)
    const purposeRows = await this.prisma.$queryRaw<{ user_id: string | null; purpose: string }[]>(Prisma.sql`
      SELECT user_id, purpose FROM audit_logs
      WHERE patient_id = ${patientId}::uuid AND purpose IS NOT NULL AND occurred_at >= ${start} AND occurred_at < ${end}
      GROUP BY user_id, purpose ORDER BY max(occurred_at) DESC`);
    const purposesOf = (uid: unknown) => purposeRows.filter((x) => x.user_id === uid).slice(0, 10).map((x) => x.purpose);
    const timeline = await this.prisma.auditLog.findMany({ where: { patientId, occurredAt: { gte: start, lt: end } }, orderBy: { occurredAt: 'desc' }, take: 100 });
    await this.audit.log({ action: 'read', entity: 'audit_logs', patientId, purpose: `Accès au dossier du patient du ${from} au ${to}` });
    return {
      patient: { id: patient.id, patientNo: patient.patientNo, name: `${patient.lastName} ${patient.firstName}` },
      period: { from, to },
      byUser: rows.map((r) => ({
        userId: r.user_id, email: r.email ?? 'Système (traitement automatique)', name: r.name || null, roles: r.roles,
        reads: r.reads, changes: r.changes, exports: r.exports, firstAt: r.first_at, lastAt: r.last_at, purposes: purposesOf(r.user_id),
      })),
      timeline: await this.decorate(timeline),
    };
  }

  /** Activité d'un compte : volume par action et par objet, dernières actions. */
  async userActivity(userId: string, p: PeriodDto) {
    const u = await this.prisma.user.findUnique({ where: { id: userId }, include: { staff: true } });
    if (!u) throw new NotFoundException('Compte introuvable');
    const { start, end, from, to } = this.period(p.from, p.to, 30);
    const [byAction, byEntity, patients, last] = await Promise.all([
      this.prisma.auditLog.groupBy({ by: ['action'], where: { userId, occurredAt: { gte: start, lt: end } }, _count: true }),
      this.prisma.auditLog.groupBy({ by: ['entity'], where: { userId, occurredAt: { gte: start, lt: end } }, _count: true, orderBy: { _count: { entity: 'desc' } }, take: 15 }),
      this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(DISTINCT patient_id)::int AS n FROM audit_logs WHERE user_id = ${userId}::uuid AND patient_id IS NOT NULL AND occurred_at >= ${start} AND occurred_at < ${end}`),
      this.prisma.auditLog.findMany({ where: { userId, occurredAt: { gte: start, lt: end } }, orderBy: { occurredAt: 'desc' }, take: 50 }),
    ]);
    await this.audit.log({ action: 'read', entity: 'audit_logs', entityId: userId, purpose: `Activité du compte ${u.email} du ${from} au ${to}` });
    return {
      user: { id: u.id, email: u.email, name: u.staff ? `${u.staff.lastName} ${u.staff.firstName}` : null },
      period: { from, to },
      byAction: byAction.map((a) => ({ action: a.action, label: ACTION_FR[a.action], count: a._count })).sort((a, b) => b.count - a.count),
      byEntity: byEntity.map((e) => ({ entity: e.entity, label: ENTITY_FR[e.entity] ?? e.entity, count: e._count })),
      distinctPatients: patients[0]?.n ?? 0,
      last: await this.decorate(last),
    };
  }

  /** Sécurité : échecs de connexion, accès refusés, comptes verrouillés, exports. */
  async security(p: PeriodDto) {
    const { start, end, from, to } = this.period(p.from, p.to, 7);
    const [failures, denied, exports, locked, perDay] = await Promise.all([
      this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT u.email, count(*)::int AS n, max(a.occurred_at) AS last_at, (array_agg(DISTINCT host(a.ip)))[1:5] AS ips
        FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action = 'login_failed' AND a.occurred_at >= ${start} AND a.occurred_at < ${end}
        GROUP BY u.email ORDER BY 2 DESC LIMIT 20`),
      this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT u.email, a.entity_id AS route, count(*)::int AS n, max(a.occurred_at) AS last_at
        FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action = 'permission_denied' AND a.occurred_at >= ${start} AND a.occurred_at < ${end}
        GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20`),
      this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT u.email, a.entity, count(*)::int AS n, max(a.occurred_at) AS last_at
        FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        WHERE a.action = 'export' AND a.occurred_at >= ${start} AND a.occurred_at < ${end}
        GROUP BY 1, 2 ORDER BY 3 DESC`),
      this.prisma.user.findMany({ where: { lockedUntil: { gt: new Date() }, deletedAt: null }, select: { id: true, email: true, lockedUntil: true, failedLoginCount: true } }),
      this.prisma.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT (a.occurred_at AT TIME ZONE ${TZ})::date AS day,
               count(*) FILTER (WHERE a.action = 'login')::int AS logins, count(*) FILTER (WHERE a.action = 'login_failed')::int AS failures,
               count(*) FILTER (WHERE a.action = 'permission_denied')::int AS denied
        FROM audit_logs a WHERE a.action IN ('login','login_failed','permission_denied') AND a.occurred_at >= ${start} AND a.occurred_at < ${end}
        GROUP BY 1 ORDER BY 1`),
    ]);
    await this.audit.log({ action: 'read', entity: 'audit_logs', purpose: `Tableau de sécurité du ${from} au ${to}` });
    return {
      period: { from, to },
      perDay: perDay.map((r) => ({ day: (r.day as Date).toISOString().slice(0, 10), logins: r.logins, failures: r.failures, denied: r.denied })),
      loginFailures: failures.map((r) => ({ email: r.email ?? 'Adresse inconnue', count: r.n, lastAt: r.last_at, ips: r.ips ?? [] })),
      accessDenied: denied.map((r) => ({ email: r.email, route: r.route, count: r.n, lastAt: r.last_at })),
      exports: exports.map((r) => ({ email: r.email, dataset: r.entity, count: r.n, lastAt: r.last_at })),
      lockedAccounts: locked.map((u) => ({ id: u.id, email: u.email, lockedUntil: u.lockedUntil, failedLogins: u.failedLoginCount })),
    };
  }

  async export(q: AuditExportQueryDto) {
    const { where, label, from, to } = await this.where(q);
    const total = await this.prisma.auditLog.count({ where });
    if (total > 50_000) throw new BadRequestException(`Trop de lignes (${total}) : précisez la recherche (50 000 au maximum)`);
    const rows = await this.decorate(await this.prisma.auditLog.findMany({ where, orderBy: { occurredAt: 'asc' } }));
    const sheet: Sheet = {
      name: 'Journal d\'audit',
      columns: [
        { key: 'at', header: 'Date et heure', width: 17 }, { key: 'user', header: 'Utilisateur', width: 30 }, { key: 'action', header: 'Action', width: 16 },
        { key: 'entity', header: 'Objet', width: 24 }, { key: 'entityId', header: 'Identifiant', width: 38 }, { key: 'patient', header: 'Patient', width: 28 },
        { key: 'purpose', header: 'Finalité / motif', width: 40 }, { key: 'changes', header: 'Modifications', width: 60 }, { key: 'ip', header: 'Adresse IP', width: 15 },
      ],
      rows: rows.map((r) => ({
        at: r.atLocal, user: r.user?.email ?? 'Système', action: r.actionLabel, entity: r.entityLabel, entityId: r.entityId,
        patient: r.patient ? `${r.patient.name} (${r.patient.patientNo})` : null, purpose: r.purpose,
        changes: r.changes?.map((c) => `${c.field} : ${fmtVal(c.before)} → ${fmtVal(c.after)}`).join(' | ') ?? null, ip: r.ip,
      })),
    };
    await this.audit.log({ action: 'export', entity: 'audit_logs', purpose: `Export du journal (${total} lignes, ${q.format ?? 'xlsx'}) : ${label}`.slice(0, 255) });
    const base = `journal-audit_${from}_${to}`;
    if (q.format === 'csv') return { filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body: toCsv(sheet) };
    return { filename: `${base}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: await toXlsx([sheet], `Journal d'audit — du ${fr(from)} au ${fr(to)}`) };
  }

  // ------------------------------------------------------------------
  private period(from?: string, to?: string, defaultDays = 7) {
    const t = to ?? localDate();
    const f = from ?? addDays(t, -(defaultDays - 1));
    if (f > t) throw new BadRequestException('La date de début doit précéder la date de fin');
    if ((Date.parse(t) - Date.parse(f)) / 86_400_000 > 366) throw new BadRequestException('Période trop longue : 366 jours au maximum');
    return { from: f, to: t, start: localDateTime(f, '00:00'), end: localDateTime(addDays(t, 1), '00:00') };
  }

  private async where(q: AuditQueryDto) {
    const { start, end, from, to } = this.period(q.from, q.to);
    let userId = q.userId;
    if (!userId && q.userEmail) {
      const u = await this.prisma.user.findFirst({ where: { email: q.userEmail } });
      if (!u) throw new NotFoundException(`Aucun compte avec l'adresse ${q.userEmail}`);
      userId = u.id;
    }
    const where: Prisma.AuditLogWhereInput = {
      occurredAt: { gte: start, lt: end },
      ...(userId ? { userId } : {}), ...(q.patientId ? { patientId: q.patientId } : {}), ...(q.action ? { action: q.action } : {}),
      ...(q.entity ? { entity: q.entity } : {}), ...(q.entityId ? { entityId: q.entityId } : {}),
    };
    const label = [`du ${from} au ${to}`, q.userEmail ?? (userId ? `utilisateur ${userId}` : null), q.patientId ? `patient ${q.patientId}` : null,
      q.action ? ACTION_FR[q.action] : null, q.entity ?? null].filter(Boolean).join(', ');
    return { where, label, from, to };
  }

  /** Ajoute l'utilisateur, le patient, les libellés et le détail lisible des modifications. */
  private async decorate(rows: Prisma.AuditLogGetPayload<object>[]) {
    const userIds = [...new Set(rows.map((r) => r.userId).filter(Boolean))] as string[];
    const patientIds = [...new Set(rows.map((r) => r.patientId).filter(Boolean))] as string[];
    const [users, patients] = await Promise.all([
      userIds.length ? this.prisma.user.findMany({ where: { id: { in: userIds } }, include: { staff: true } }) : [],
      patientIds.length ? this.prisma.patient.findMany({ where: { id: { in: patientIds } } }) : [],
    ]);
    return rows.map((r) => {
      const u = users.find((x) => x.id === r.userId);
      const p = patients.find((x) => x.id === r.patientId);
      const oldV = mask(r.oldValues as Json), newV = mask(r.newValues as Json);
      let changes: { field: string; before: unknown; after: unknown }[] | null = null;
      if (r.action === 'update' && oldV && newV) {
        changes = Object.keys(newV).filter((k) => !NOISE.has(k) && JSON.stringify(oldV[k]) !== JSON.stringify(newV[k]))
          .map((k) => ({ field: k, before: oldV[k] ?? null, after: newV[k] ?? null }));
      }
      return {
        id: r.id.toString(), at: r.occurredAt,
        atLocal: new Date(r.occurredAt.getTime() + 3 * 3_600_000).toISOString().slice(0, 16).replace('T', ' '),
        user: u ? { id: u.id, email: u.email, name: u.staff ? `${u.staff.lastName} ${u.staff.firstName}` : null } : null,
        action: r.action, actionLabel: ACTION_FR[r.action] ?? r.action, entity: r.entity, entityLabel: ENTITY_FR[r.entity] ?? r.entity, entityId: r.entityId,
        patient: p ? { id: p.id, patientNo: p.patientNo, name: `${p.lastName} ${p.firstName}` } : null,
        purpose: r.purpose, ip: r.ip, requestId: r.requestId, changes,
        details: !['create', 'update', 'delete'].includes(r.action) && newV ? newV : null,
      };
    });
  }
}

const fr = (d: string) => d.split('-').reverse().join('/');
const fmtVal = (v: unknown) => (v == null ? '∅' : typeof v === 'object' ? JSON.stringify(v) : String(v)).slice(0, 80);
