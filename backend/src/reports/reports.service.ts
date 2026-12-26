import { ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth.types.js';
import { kpi, pct, resolvePeriod, round, TZ, type Period } from './period.js';
import type { PeriodQueryDto } from './dto.js';

type Row = Record<string, unknown>;
const n = (x: unknown) => (x == null ? 0 : Number(x));
const day = (x: unknown) => (x instanceof Date ? x.toISOString().slice(0, 10) : String(x));
export const METHOD_FR: Record<string, string> = {
  cash: 'Espèces', mvola: 'MVola', orange_money: 'Orange Money', airtel_money: 'Airtel Money', card: 'Carte bancaire', bank_transfer: 'Virement', cheque: 'Chèque',
};
export const ITEM_FR: Record<string, string> = {
  consultation: 'Consultations', act: 'Actes', drug: 'Médicaments', lab_test: 'Analyses', imaging: 'Imagerie', room_day: 'Hospitalisation', nursing: 'Soins', other: 'Autres',
};
const APPT_FR: Record<string, string> = {
  pending_validation: 'À valider', planned: 'Planifié', confirmed: 'Confirmé', checked_in: 'Arrivé', completed: 'Honoré', cancelled: 'Annulé', rescheduled: 'Reporté', no_show: 'Non honoré',
};
const CHANNEL_FR: Record<string, string> = { web: 'Web', mobile: 'Application', phone: 'Téléphone', sms: 'SMS', email: 'E-mail', walk_in: 'Sur place', whatsapp: 'WhatsApp' };
const MODALITY_FR: Record<string, string> = { xray: 'Radiographie', ultrasound: 'Échographie', ct: 'Scanner', mri: 'IRM', mammography: 'Mammographie', ecg: 'ECG', endoscopy: 'Endoscopie', other: 'Autre' };
const DISCHARGE_FR: Record<string, string> = { home: 'Domicile', transfer_out: 'Transfert', against_medical_advice: 'Contre avis médical', deceased: 'Décès', escaped: 'Fugue' };
const MOVE_FR: Record<string, string> = {
  receipt: 'Réceptions', dispensation: 'Délivrances', administration: 'Administrations (service)', return_patient: 'Retours patients', return_supplier: 'Retours fournisseurs',
  transfer_in: 'Transferts entrants', transfer_out: 'Transferts sortants', expired_destruction: 'Destructions de périmés', loss: 'Pertes et casse', inventory_adjustment: 'Écarts d\'inventaire',
};

/**
 * Tableaux de bord. Les chiffres sont calculés à la demande à partir des données
 * (pas de copie à resynchroniser). Les journées sont celles de Madagascar.
 */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private q<T = Row>(sql: Prisma.Sql) { return this.prisma.$queryRaw<T[]>(sql); }
  private local(col: Prisma.Sql) { return Prisma.sql`(${col} AT TIME ZONE ${TZ})::date`; }
  private series(p: Period) { return Prisma.sql`generate_series(${p.from}::date, ${p.to}::date, interval '1 day')`; }

  // ------------------------------------------------------------------
  // Synthèse de la direction
  // ------------------------------------------------------------------
  async overview(dto: PeriodQueryDto, user: AuthUser) {
    const can = (p: string) => user.permissions.includes(p);
    if (!can('reports:clinical') && !can('reports:finance') && !can('reports:pharmacy')) throw new ForbiddenException('Accès réservé à la direction');
    const { cur, prev } = resolvePeriod(dto.from, dto.to);
    const cmp = dto.compare !== false;
    const both = async <T>(f: (p: Period) => Promise<T>) => ({ cur: await f(cur), prev: cmp ? await f(prev) : undefined });
    const K = <T>(r: { cur: T; prev?: T }, get: (x: T) => number | null) => kpi(get(r.cur), r.prev === undefined ? undefined : get(r.prev));

    const out: Record<string, unknown> = { period: { from: cur.from, to: cur.to, days: cur.days }, comparedTo: cmp ? { from: prev.from, to: prev.to } : null };
    if (can('reports:clinical')) {
      const act = await both((p) => this.activity(p));
      const occ = await this.bedsNow();
      out.activity = {
        patientsSeen: K(act, (a) => a.patients), consultations: K(act, (a) => a.consultations), newPatients: K(act, (a) => a.newPatients),
        appointments: K(act, (a) => a.appointments), noShowRatePct: K(act, (a) => a.noShowRate), avgWaitMinutes: K(act, (a) => a.avgWait),
        labRequests: K(act, (a) => a.labRequests), labTurnaroundHours: K(act, (a) => a.labTat), imagingExams: K(act, (a) => a.imaging),
        admissions: K(act, (a) => a.admissions), avgLengthOfStayDays: K(act, (a) => a.alos),
      };
      out.hospitalNow = occ;
    }
    if (can('reports:finance')) {
      const fin = await both((p) => this.money(p));
      const outstanding = await this.outstandingTotal();
      out.finance = {
        collectedNet: K(fin, (f) => f.net), invoiced: K(fin, (f) => f.invoiced), insurerShare: K(fin, (f) => f.insurer),
        discounts: K(fin, (f) => f.discounts), averageInvoice: K(fin, (f) => f.avgInvoice), outstandingNow: outstanding,
      };
    }
    if (can('reports:pharmacy')) out.pharmacyNow = await this.stockNow();
    return out;
  }

  // ------------------------------------------------------------------
  // Activité clinique
  // ------------------------------------------------------------------
  async clinical(dto: PeriodQueryDto) {
    const { cur: p, prev } = resolvePeriod(dto.from, dto.to);
    const [perDay, byDoctor, diagnoses, apptStatus, apptChannel, waitPerDay, labTests, labPriority, imaging, stays, discharge] = await Promise.all([
      this.q(Prisma.sql`
        SELECT d::date AS day, COALESCE(c.n, 0)::int AS consultations, COALESCE(c.p, 0)::int AS patients
        FROM ${this.series(p)} d
        LEFT JOIN (SELECT ${this.local(Prisma.sql`started_at`)} AS day, count(*) AS n, count(DISTINCT patient_id) AS p
                   FROM consultations WHERE status <> 'cancelled' AND started_at >= ${p.start} AND started_at < ${p.end} GROUP BY 1) c ON c.day = d::date
        ORDER BY 1`),
      this.q(Prisma.sql`
        SELECT s.id, concat_ws(' ', s.title, s.last_name, s.first_name) AS name, sp.name AS specialty,
               count(*)::int AS consultations, count(DISTINCT c.patient_id)::int AS patients,
               avg(EXTRACT(EPOCH FROM (c.closed_at - c.started_at)) / 60) FILTER (WHERE c.closed_at IS NOT NULL AND c.closed_at - c.started_at < interval '4 hours')::float8 AS avg_minutes
        FROM consultations c JOIN staff s ON s.id = c.staff_id LEFT JOIN specialties sp ON sp.id = s.specialty_id
        WHERE c.status <> 'cancelled' AND c.started_at >= ${p.start} AND c.started_at < ${p.end}
        GROUP BY 1, 2, 3 ORDER BY 4 DESC`),
      this.q(Prisma.sql`
        SELECT d.icd10_code AS code, coalesce(i.label, max(d.label)) AS label, count(*)::int AS n
        FROM consultation_diagnoses d JOIN consultations c ON c.id = d.consultation_id LEFT JOIN icd10_codes i ON i.code = d.icd10_code
        WHERE c.status <> 'cancelled' AND c.started_at >= ${p.start} AND c.started_at < ${p.end}
        GROUP BY d.icd10_code, i.label ORDER BY 3 DESC LIMIT 10`),
      this.q(Prisma.sql`SELECT status::text AS k, count(*)::int AS n FROM appointments WHERE slot_start >= ${p.start} AND slot_start < ${p.end} GROUP BY 1 ORDER BY 2 DESC`),
      this.q(Prisma.sql`SELECT channel::text AS k, count(*)::int AS n FROM appointments WHERE slot_start >= ${p.start} AND slot_start < ${p.end} AND status NOT IN ('cancelled','rescheduled') GROUP BY 1 ORDER BY 2 DESC`),
      this.q(Prisma.sql`
        SELECT d::date AS day, round(w.m::numeric, 1)::float8 AS minutes, COALESCE(w.n, 0)::int AS tickets
        FROM ${this.series(p)} d
        LEFT JOIN (SELECT queue_date AS day, avg(EXTRACT(EPOCH FROM (called_at - arrived_at)) / 60) AS m, count(*) AS n
                   FROM queue_tickets WHERE called_at IS NOT NULL AND queue_date BETWEEN ${p.from}::date AND ${p.to}::date GROUP BY 1) w ON w.day = d::date
        ORDER BY 1`),
      this.q(Prisma.sql`
        SELECT t.code, t.name, t.turnaround_hours AS target, count(*)::int AS n,
               avg(EXTRACT(EPOCH FROM (r.completed_at - r.requested_at)) / 3600) FILTER (WHERE r.completed_at IS NOT NULL)::float8 AS avg_hours,
               (percentile_cont(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (r.completed_at - r.requested_at)) / 3600) FILTER (WHERE r.completed_at IS NOT NULL))::float8 AS median_hours,
               count(*) FILTER (WHERE r.completed_at IS NOT NULL AND t.turnaround_hours IS NOT NULL AND r.completed_at - r.requested_at <= make_interval(hours => t.turnaround_hours))::int AS on_time,
               count(*) FILTER (WHERE r.completed_at IS NOT NULL)::int AS completed
        FROM lab_request_items i JOIN lab_requests r ON r.id = i.request_id JOIN lab_tests t ON t.id = i.test_id
        WHERE r.status <> 'cancelled' AND r.requested_at >= ${p.start} AND r.requested_at < ${p.end}
        GROUP BY 1, 2, 3 ORDER BY 4 DESC LIMIT 15`),
      this.q(Prisma.sql`
        SELECT r.priority::text AS k, count(*)::int AS n,
               avg(EXTRACT(EPOCH FROM (r.completed_at - r.requested_at)) / 3600) FILTER (WHERE r.completed_at IS NOT NULL)::float8 AS avg_hours,
               (SELECT count(*) FROM lab_results x JOIN lab_request_items xi ON xi.id = x.request_item_id JOIN lab_requests xr ON xr.id = xi.request_id
                WHERE xr.priority = r.priority AND x.status = 'validated' AND x.flag IN ('critical_low','critical_high')
                  AND xr.requested_at >= ${p.start} AND xr.requested_at < ${p.end})::int AS critical
        FROM lab_requests r WHERE r.status <> 'cancelled' AND r.requested_at >= ${p.start} AND r.requested_at < ${p.end} GROUP BY r.priority ORDER BY r.priority`),
      this.q(Prisma.sql`
        SELECT e.modality::text AS k, count(*)::int AS n,
               avg(EXTRACT(EPOCH FROM (rep.finalized_at - r.performed_at)) / 3600) FILTER (WHERE rep.is_final)::float8 AS report_hours
        FROM imaging_requests r JOIN imaging_exams e ON e.id = r.exam_id LEFT JOIN imaging_reports rep ON rep.request_id = r.id
        WHERE r.status <> 'cancelled' AND r.requested_at >= ${p.start} AND r.requested_at < ${p.end} GROUP BY 1 ORDER BY 2 DESC`),
      this.hospital(p),
      this.q(Prisma.sql`SELECT discharge_type::text AS k, count(*)::int AS n FROM stays WHERE status = 'discharged' AND discharged_at >= ${p.start} AND discharged_at < ${p.end} GROUP BY 1 ORDER BY 2 DESC`),
    ]);
    const act = await this.activity(p);
    const before = dto.compare !== false ? await this.activity(prev) : null;
    const completed = n(apptStatus.find((a) => a.k === 'completed')?.n), noShow = n(apptStatus.find((a) => a.k === 'no_show')?.n);
    return {
      period: { from: p.from, to: p.to, days: p.days },
      summary: {
        consultations: kpi(act.consultations, before?.consultations), patientsSeen: kpi(act.patients, before?.patients),
        newPatients: kpi(act.newPatients, before?.newPatients), avgWaitMinutes: kpi(act.avgWait, before?.avgWait),
      },
      consultationsPerDay: perDay.map((r) => ({ day: day(r.day), consultations: n(r.consultations), patients: n(r.patients) })),
      byDoctor: byDoctor.map((r) => ({ name: r.name, specialty: r.specialty, consultations: n(r.consultations), patients: n(r.patients), avgMinutes: round(r.avg_minutes as number) })),
      topDiagnoses: diagnoses.map((r) => ({ code: r.code, label: r.label, count: n(r.n) })),
      appointments: {
        byStatus: apptStatus.map((r) => ({ status: r.k, label: APPT_FR[r.k as string], count: n(r.n) })),
        byChannel: apptChannel.map((r) => ({ channel: r.k, label: CHANNEL_FR[r.k as string], count: n(r.n) })),
        noShowRatePct: pct(noShow, completed + noShow),
      },
      waitingPerDay: waitPerDay.map((r) => ({ day: day(r.day), avgMinutes: r.minutes == null ? null : n(r.minutes), tickets: n(r.tickets) })),
      laboratory: {
        byTest: labTests.map((r) => ({
          code: r.code, name: r.name, requests: n(r.n), targetHours: r.target, avgHours: round(r.avg_hours as number), medianHours: round(r.median_hours as number),
          onTimePct: r.target == null ? null : pct(n(r.on_time), n(r.completed)),
        })),
        byPriority: labPriority.map((r) => ({ priority: r.k, requests: n(r.n), avgHours: round(r.avg_hours as number), criticalResults: n(r.critical) })),
      },
      imaging: imaging.map((r) => ({ modality: r.k, label: MODALITY_FR[r.k as string], exams: n(r.n), avgReportHours: round(r.report_hours as number) })),
      hospital: { ...stays, dischargeTypes: discharge.map((r) => ({ type: r.k, label: DISCHARGE_FR[r.k as string], count: n(r.n) })) },
    };
  }

  // ------------------------------------------------------------------
  // Finances
  // ------------------------------------------------------------------
  async finance(dto: PeriodQueryDto) {
    const { cur: p, prev } = resolvePeriod(dto.from, dto.to);
    const [perDay, byMethod, byType, byInsurer, aging, topUnpaid, cash] = await Promise.all([
      this.q(Prisma.sql`
        SELECT d::date AS day, COALESCE(pm.v, 0)::float8 AS collected, COALESCE(rf.v, 0)::float8 AS refunds
        FROM ${this.series(p)} d
        LEFT JOIN (SELECT ${this.local(Prisma.sql`paid_at`)} AS day, sum(amount) AS v FROM payments
                   WHERE status IN ('succeeded','refunded') AND paid_at >= ${p.start} AND paid_at < ${p.end} GROUP BY 1) pm ON pm.day = d::date
        LEFT JOIN (SELECT ${this.local(Prisma.sql`refunded_at`)} AS day, sum(amount) AS v FROM refunds
                   WHERE refunded_at >= ${p.start} AND refunded_at < ${p.end} GROUP BY 1) rf ON rf.day = d::date
        ORDER BY 1`),
      this.q(Prisma.sql`SELECT method::text AS k, count(*)::int AS n, sum(amount)::float8 AS v FROM payments
                        WHERE status IN ('succeeded','refunded') AND paid_at >= ${p.start} AND paid_at < ${p.end} GROUP BY 1 ORDER BY 3 DESC`),
      this.q(Prisma.sql`SELECT l.item_type::text AS k, sum(l.line_total)::float8 AS v FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id
                        WHERE i.kind = 'invoice' AND i.status NOT IN ('cancelled','draft') AND i.issued_at >= ${p.start} AND i.issued_at < ${p.end} GROUP BY 1 ORDER BY 2 DESC`),
      this.q(Prisma.sql`
        SELECT ins.code, ins.name, count(*)::int AS invoices, sum(i.insurer_share)::float8 AS v
        FROM invoices i JOIN patient_insurances pi ON pi.id = i.patient_insurance_id JOIN insurers ins ON ins.id = pi.insurer_id
        WHERE i.kind = 'invoice' AND i.status NOT IN ('cancelled','draft') AND i.insurer_share > 0 AND i.issued_at >= ${p.start} AND i.issued_at < ${p.end}
        GROUP BY 1, 2 ORDER BY 4 DESC`),
      this.q(Prisma.sql`
        SELECT CASE WHEN now() - issued_at <= interval '7 days' THEN '0-7' WHEN now() - issued_at <= interval '30 days' THEN '8-30'
                    WHEN now() - issued_at <= interval '90 days' THEN '31-90' ELSE '90+' END AS k,
               count(*)::int AS n, sum(patient_share - amount_paid)::float8 AS v
        FROM invoices WHERE kind = 'invoice' AND status IN ('issued','partially_paid') GROUP BY 1`),
      this.q(Prisma.sql`
        SELECT i.id, i.invoice_no, i.issued_at, concat_ws(' ', p.last_name, p.first_name) AS patient, p.phone,
               (i.patient_share - i.amount_paid)::float8 AS balance, EXTRACT(DAY FROM now() - i.issued_at)::int AS days
        FROM invoices i LEFT JOIN patients p ON p.id = i.patient_id
        WHERE i.kind = 'invoice' AND i.status IN ('issued','partially_paid') ORDER BY balance DESC LIMIT 10`),
      this.q(Prisma.sql`SELECT count(*)::int AS n, COALESCE(sum(difference), 0)::float8 AS diff, count(*) FILTER (WHERE status = 'closed')::int AS to_validate
                        FROM cash_sessions WHERE closed_at >= ${p.start} AND closed_at < ${p.end}`),
    ]);
    const m = await this.money(p);
    const mp = dto.compare !== false ? await this.money(prev) : null;
    const order = ['0-7', '8-30', '31-90', '90+'];
    return {
      period: { from: p.from, to: p.to, days: p.days },
      summary: {
        collected: kpi(m.collected, mp?.collected), refunds: kpi(m.refunds, mp?.refunds), collectedNet: kpi(m.net, mp?.net),
        invoiced: kpi(m.invoiced, mp?.invoiced), invoices: kpi(m.invoices, mp?.invoices), averageInvoice: kpi(m.avgInvoice, mp?.avgInvoice),
        insurerShare: kpi(m.insurer, mp?.insurer), discounts: kpi(m.discounts, mp?.discounts),
      },
      collectedPerDay: perDay.map((r) => ({ day: day(r.day), collected: n(r.collected), refunds: n(r.refunds), net: n(r.collected) - n(r.refunds) })),
      byMethod: byMethod.map((r) => ({ method: r.k, label: METHOD_FR[r.k as string], payments: n(r.n), amount: n(r.v), sharePct: pct(n(r.v), m.collected) })),
      invoicedByType: byType.map((r) => ({ type: r.k, label: ITEM_FR[r.k as string], amount: n(r.v), sharePct: pct(n(r.v), m.invoiced) })),
      insurersToBill: byInsurer.map((r) => ({ code: r.code, insurer: r.name, invoices: n(r.invoices), amount: n(r.v) })),
      outstanding: {
        total: await this.outstandingTotal(),
        byAge: order.map((k) => { const r = aging.find((a) => a.k === k); return { ageDays: k, invoices: n(r?.n), amount: n(r?.v) }; }),
        largest: topUnpaid.map((r) => ({ invoiceId: r.id, invoiceNo: r.invoice_no, issuedAt: r.issued_at, patient: r.patient || 'Vente au comptoir', phone: r.phone, balance: n(r.balance), days: n(r.days) })),
      },
      cashSessions: { closed: n(cash[0]?.n), totalDifference: n(cash[0]?.diff), toValidate: n(cash[0]?.to_validate) },
    };
  }

  // ------------------------------------------------------------------
  // Pharmacie
  // ------------------------------------------------------------------
  async pharmacy(dto: PeriodQueryDto) {
    const { cur: p } = resolvePeriod(dto.from, dto.to);
    const [disp, topQty, moves, stock] = await Promise.all([
      this.q(Prisma.sql`
        SELECT count(*)::int AS n, count(*) FILTER (WHERE d.prescription_id IS NULL)::int AS counter,
               COALESCE(sum(x.v), 0)::float8 AS value
        FROM dispensations d LEFT JOIN (SELECT dispensation_id, sum(quantity * unit_price) AS v FROM dispensation_lines GROUP BY 1) x ON x.dispensation_id = d.id
        WHERE d.status = 'dispensed' AND d.dispensed_at >= ${p.start} AND d.dispensed_at < ${p.end}`),
      this.q(Prisma.sql`
        SELECT dr.code, dr.name, (-sum(m.quantity))::int AS qty, (-sum(m.quantity * dr.unit_price))::float8 AS value
        FROM stock_movements m JOIN stock_batches b ON b.id = m.batch_id JOIN drugs dr ON dr.id = b.drug_id
        WHERE m.movement_type IN ('dispensation','administration','return_patient') AND m.performed_at >= ${p.start} AND m.performed_at < ${p.end}
        GROUP BY 1, 2 HAVING -sum(m.quantity) > 0 ORDER BY 3 DESC LIMIT 10`),
      this.q(Prisma.sql`
        SELECT m.movement_type::text AS k, count(*)::int AS n, sum(m.quantity)::int AS qty, sum(m.quantity * b.unit_cost)::float8 AS value
        FROM stock_movements m JOIN stock_batches b ON b.id = m.batch_id
        WHERE m.performed_at >= ${p.start} AND m.performed_at < ${p.end} GROUP BY 1 ORDER BY 2 DESC`),
      this.stockNow(true),
    ]);
    const lossValue = moves.filter((m) => ['loss', 'expired_destruction'].includes(m.k as string)).reduce((s, m) => s - n(m.value), 0);
    return {
      period: { from: p.from, to: p.to, days: p.days },
      dispensations: { delivered: n(disp[0]?.n), counterSales: n(disp[0]?.counter), onPrescription: n(disp[0]?.n) - n(disp[0]?.counter), salesValue: n(disp[0]?.value) },
      topDrugs: topQty.map((r) => ({ code: r.code, name: r.name, quantity: n(r.qty), value: n(r.value) })),
      movements: moves.map((r) => ({ type: r.k, label: MOVE_FR[r.k as string], movements: n(r.n), quantity: n(r.qty), valueAtCost: n(r.value) })),
      lossesAtCost: lossValue,
      stockNow: stock,
    };
  }

  // ------------------------------------------------------------------
  // Mes statistiques (médecin)
  // ------------------------------------------------------------------
  async mine(dto: PeriodQueryDto, user: AuthUser) {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const { cur: p, prev } = resolvePeriod(dto.from, dto.to);
    const me = user.staffId;
    const counts = async (x: Period) => (await this.q(Prisma.sql`
      SELECT (SELECT count(*) FROM consultations WHERE staff_id = ${me}::uuid AND status <> 'cancelled' AND started_at >= ${x.start} AND started_at < ${x.end})::int AS consultations,
             (SELECT count(DISTINCT patient_id) FROM consultations WHERE staff_id = ${me}::uuid AND status <> 'cancelled' AND started_at >= ${x.start} AND started_at < ${x.end})::int AS patients,
             (SELECT count(*) FROM prescriptions WHERE prescriber_id = ${me}::uuid AND status <> 'cancelled' AND issued_at >= ${x.start} AND issued_at < ${x.end})::int AS prescriptions,
             (SELECT count(*) FROM lab_requests WHERE requested_by = ${me}::uuid AND status <> 'cancelled' AND requested_at >= ${x.start} AND requested_at < ${x.end})::int AS lab,
             (SELECT count(*) FROM imaging_requests WHERE requested_by = ${me}::uuid AND status <> 'cancelled' AND requested_at >= ${x.start} AND requested_at < ${x.end})::int AS imaging,
             (SELECT avg(EXTRACT(EPOCH FROM (closed_at - started_at)) / 60) FROM consultations
               WHERE staff_id = ${me}::uuid AND closed_at IS NOT NULL AND closed_at - started_at < interval '4 hours' AND started_at >= ${x.start} AND started_at < ${x.end})::float8 AS avg_minutes`))[0];
    const [c, b, perDay, diagnoses, inpatients] = await Promise.all([
      counts(p), dto.compare !== false ? counts(prev) : Promise.resolve(null),
      this.q(Prisma.sql`
        SELECT d::date AS day, COALESCE(c.n, 0)::int AS n FROM ${this.series(p)} d
        LEFT JOIN (SELECT ${this.local(Prisma.sql`started_at`)} AS day, count(*) AS n FROM consultations
                   WHERE staff_id = ${me}::uuid AND status <> 'cancelled' AND started_at >= ${p.start} AND started_at < ${p.end} GROUP BY 1) c ON c.day = d::date ORDER BY 1`),
      this.q(Prisma.sql`
        SELECT d.icd10_code AS code, coalesce(i.label, max(d.label)) AS label, count(*)::int AS n
        FROM consultation_diagnoses d JOIN consultations c ON c.id = d.consultation_id LEFT JOIN icd10_codes i ON i.code = d.icd10_code
        WHERE c.staff_id = ${me}::uuid AND c.status <> 'cancelled' AND c.started_at >= ${p.start} AND c.started_at < ${p.end}
        GROUP BY d.icd10_code, i.label ORDER BY 3 DESC LIMIT 10`),
      this.q(Prisma.sql`SELECT count(*)::int AS n FROM stays WHERE attending_doctor_id = ${me}::uuid AND status = 'admitted'`),
    ]);
    const K = (k: string) => kpi(n(c[k]), b ? n(b[k]) : undefined);
    return {
      period: { from: p.from, to: p.to, days: p.days },
      summary: {
        consultations: K('consultations'), patients: K('patients'), prescriptions: K('prescriptions'), labRequests: K('lab'), imagingRequests: K('imaging'),
        avgConsultationMinutes: kpi(round(c.avg_minutes as number), b ? round(b.avg_minutes as number) : undefined),
      },
      consultationsPerDay: perDay.map((r) => ({ day: day(r.day), consultations: n(r.n) })),
      topDiagnoses: diagnoses.map((r) => ({ code: r.code, label: r.label, count: n(r.n) })),
      inpatientsNow: n(inpatients[0]?.n),
    };
  }

  // ------------------------------------------------------------------
  // Briques de calcul
  // ------------------------------------------------------------------
  private async activity(p: Period) {
    const r = (await this.q(Prisma.sql`
      SELECT
        (SELECT count(*) FROM consultations WHERE status <> 'cancelled' AND started_at >= ${p.start} AND started_at < ${p.end})::int AS consultations,
        (SELECT count(DISTINCT patient_id) FROM consultations WHERE status <> 'cancelled' AND started_at >= ${p.start} AND started_at < ${p.end})::int AS patients,
        (SELECT count(*) FROM patients WHERE deleted_at IS NULL AND merged_into_id IS NULL AND created_at >= ${p.start} AND created_at < ${p.end})::int AS new_patients,
        (SELECT count(*) FROM appointments WHERE status NOT IN ('cancelled','rescheduled') AND slot_start >= ${p.start} AND slot_start < ${p.end})::int AS appointments,
        (SELECT count(*) FROM appointments WHERE status = 'completed' AND slot_start >= ${p.start} AND slot_start < ${p.end})::int AS honored,
        (SELECT count(*) FROM appointments WHERE status = 'no_show' AND slot_start >= ${p.start} AND slot_start < ${p.end})::int AS no_show,
        (SELECT avg(EXTRACT(EPOCH FROM (called_at - arrived_at)) / 60) FROM queue_tickets WHERE called_at IS NOT NULL AND queue_date BETWEEN ${p.from}::date AND ${p.to}::date)::float8 AS avg_wait,
        (SELECT count(*) FROM lab_requests WHERE status <> 'cancelled' AND requested_at >= ${p.start} AND requested_at < ${p.end})::int AS lab,
        (SELECT avg(EXTRACT(EPOCH FROM (completed_at - requested_at)) / 3600) FROM lab_requests WHERE completed_at IS NOT NULL AND requested_at >= ${p.start} AND requested_at < ${p.end})::float8 AS lab_tat,
        (SELECT count(*) FROM imaging_requests WHERE status IN ('performed','reported') AND requested_at >= ${p.start} AND requested_at < ${p.end})::int AS imaging,
        (SELECT count(*) FROM stays WHERE admitted_at >= ${p.start} AND admitted_at < ${p.end})::int AS admissions,
        (SELECT avg(EXTRACT(EPOCH FROM (discharged_at - admitted_at)) / 86400) FROM stays WHERE status = 'discharged' AND discharged_at >= ${p.start} AND discharged_at < ${p.end})::float8 AS alos`))[0];
    return {
      consultations: n(r.consultations), patients: n(r.patients), newPatients: n(r.new_patients), appointments: n(r.appointments),
      noShowRate: pct(n(r.no_show), n(r.honored) + n(r.no_show)), avgWait: round(r.avg_wait as number), labRequests: n(r.lab),
      labTat: round(r.lab_tat as number), imaging: n(r.imaging), admissions: n(r.admissions), alos: round(r.alos as number),
    };
  }

  private async money(p: Period) {
    const r = (await this.q(Prisma.sql`
      SELECT
        (SELECT COALESCE(sum(amount), 0) FROM payments WHERE status IN ('succeeded','refunded') AND paid_at >= ${p.start} AND paid_at < ${p.end})::float8 AS collected,
        (SELECT COALESCE(sum(amount), 0) FROM refunds WHERE refunded_at >= ${p.start} AND refunded_at < ${p.end})::float8 AS refunds,
        (SELECT COALESCE(sum(total), 0) FROM invoices WHERE kind = 'invoice' AND status NOT IN ('cancelled','draft') AND issued_at >= ${p.start} AND issued_at < ${p.end})::float8 AS invoiced,
        (SELECT count(*) FROM invoices WHERE kind = 'invoice' AND status NOT IN ('cancelled','draft') AND issued_at >= ${p.start} AND issued_at < ${p.end})::int AS invoices,
        (SELECT COALESCE(sum(insurer_share), 0) FROM invoices WHERE kind = 'invoice' AND status NOT IN ('cancelled','draft') AND issued_at >= ${p.start} AND issued_at < ${p.end})::float8 AS insurer,
        (SELECT COALESCE(sum(discount_amount), 0) FROM invoices WHERE kind = 'invoice' AND status NOT IN ('cancelled','draft') AND issued_at >= ${p.start} AND issued_at < ${p.end})::float8 AS discounts`))[0];
    return {
      collected: n(r.collected), refunds: n(r.refunds), net: n(r.collected) - n(r.refunds), invoiced: n(r.invoiced), invoices: n(r.invoices),
      avgInvoice: n(r.invoices) ? Math.round(n(r.invoiced) / n(r.invoices)) : 0, insurer: n(r.insurer), discounts: n(r.discounts),
    };
  }

  private async outstandingTotal() {
    const r = (await this.q(Prisma.sql`SELECT count(*)::int AS n, COALESCE(sum(patient_share - amount_paid), 0)::float8 AS v FROM invoices WHERE kind = 'invoice' AND status IN ('issued','partially_paid')`))[0];
    return { invoices: n(r.n), amount: n(r.v) };
  }

  private async hospital(p: Period) {
    const r = (await this.q(Prisma.sql`
      WITH beds_total AS (SELECT count(*) AS n FROM beds b JOIN rooms r ON r.id = b.room_id WHERE r.is_active AND b.status <> 'out_of_service'),
           window_ AS (SELECT ${p.start}::timestamptz AS a, LEAST(${p.end}::timestamptz, now()) AS b)
      SELECT
        (SELECT count(*) FROM stays WHERE admitted_at >= ${p.start} AND admitted_at < ${p.end})::int AS admissions,
        (SELECT count(*) FROM stays WHERE status = 'discharged' AND discharged_at >= ${p.start} AND discharged_at < ${p.end})::int AS discharges,
        (SELECT avg(EXTRACT(EPOCH FROM (discharged_at - admitted_at)) / 86400) FROM stays WHERE status = 'discharged' AND discharged_at >= ${p.start} AND discharged_at < ${p.end})::float8 AS alos,
        (SELECT COALESCE(sum(EXTRACT(EPOCH FROM (LEAST(COALESCE(ba.end_at, now()), w.b) - GREATEST(ba.start_at, w.a)))), 0)
           FROM bed_assignments ba, window_ w WHERE ba.start_at < w.b AND COALESCE(ba.end_at, now()) > w.a)::float8 AS occupied_seconds,
        (SELECT n FROM beds_total)::int AS beds,
        (SELECT GREATEST(EXTRACT(EPOCH FROM (w.b - w.a)), 0) FROM window_ w)::float8 AS window_seconds`))[0];
    const capacity = n(r.beds) * n(r.window_seconds);
    return {
      admissions: n(r.admissions), discharges: n(r.discharges), avgLengthOfStayDays: round(r.alos as number),
      bedDaysOccupied: round(n(r.occupied_seconds) / 86400), occupancyRatePct: capacity ? round((n(r.occupied_seconds) / capacity) * 100) : null, beds: n(r.beds),
    };
  }

  private async bedsNow() {
    const rows = await this.q(Prisma.sql`SELECT b.status::text AS k, count(*)::int AS n FROM beds b JOIN rooms r ON r.id = b.room_id WHERE r.is_active GROUP BY 1`);
    const total = rows.reduce((s, r) => s + n(r.n), 0);
    const occ = n(rows.find((r) => r.k === 'occupied')?.n);
    const req = await this.q(Prisma.sql`SELECT count(*)::int AS n FROM stays WHERE status = 'requested'`);
    return { beds: total, occupied: occ, available: n(rows.find((r) => r.k === 'available')?.n), occupancyRatePct: pct(occ, total), admissionRequests: n(req[0]?.n) };
  }

  private async stockNow(details = false) {
    const rows = await this.q(Prisma.sql`
      SELECT d.id, d.code, d.name, d.reorder_level, d.is_critical,
             COALESCE(sum(b.qty_on_hand - b.qty_reserved) FILTER (WHERE NOT b.is_quarantined AND b.expiry_date > current_date), 0)::int AS available,
             COALESCE(sum(b.qty_on_hand * b.unit_cost), 0)::float8 AS value,
             COALESCE(sum(b.qty_on_hand * b.unit_cost) FILTER (WHERE b.qty_on_hand > 0 AND b.expiry_date <= current_date + 90), 0)::float8 AS expiring_value,
             COALESCE(sum(b.qty_on_hand) FILTER (WHERE b.qty_on_hand > 0 AND b.expiry_date <= current_date), 0)::int AS expired_qty
      FROM drugs d LEFT JOIN stock_batches b ON b.drug_id = d.id
      WHERE d.is_active GROUP BY 1, 2, 3, 4, 5 ORDER BY 3`);
    const out = rows.filter((r) => n(r.available) <= 0), low = rows.filter((r) => n(r.available) > 0 && n(r.available) <= n(r.reorder_level));
    const res = {
      stockValue: rows.reduce((s, r) => s + n(r.value), 0),
      outOfStock: out.length, belowReorder: low.length, criticalOut: out.filter((r) => r.is_critical).map((r) => r.code as string),
      expiringIn90DaysValue: rows.reduce((s, r) => s + n(r.expiring_value), 0),
      expiredUnits: rows.reduce((s, r) => s + n(r.expired_qty), 0),
    };
    if (!details) return res;
    return {
      ...res,
      toReorder: [...out, ...low].map((r) => ({ code: r.code, name: r.name, available: n(r.available), reorderLevel: n(r.reorder_level), isCritical: !!r.is_critical })),
    };
  }
}
