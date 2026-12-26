import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth.types.js';
import { resolvePeriod, TZ, type Period } from './period.js';
import { ReportsService } from './reports.service.js';
import type { Dataset, ExportQueryDto } from './dto.js';

import { toCsv, toXlsx, type Sheet } from './spreadsheet.js';

const MAX_ROWS = 50_000;
/** Permission métier exigée en plus de « reports:export ». */
const NEEDS: Record<Dataset, string> = {
  dashboard: 'reports:clinical', consultations: 'reports:clinical', invoices: 'reports:finance', payments: 'reports:finance',
  dispensations: 'reports:pharmacy', 'stock-movements': 'reports:pharmacy', stock: 'reports:pharmacy',
};
const TITLE: Record<Dataset, string> = {
  dashboard: 'Tableau de bord', consultations: 'Consultations', invoices: 'Factures', payments: 'Paiements',
  dispensations: 'Délivrances', 'stock-movements': 'Mouvements de stock', stock: 'État du stock',
};
const fmt = (col: Prisma.Sql) => Prisma.sql`to_char(${col} AT TIME ZONE ${TZ}, 'YYYY-MM-DD HH24:MI')`;

/** Exports Excel (.xlsx) et CSV. Chaque export est inscrit au journal d'audit. */
@Injectable()
export class ExportService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly reports: ReportsService) {}

  async export(dataset: Dataset, q: ExportQueryDto, user: AuthUser, purpose?: string) {
    const need = NEEDS[dataset];
    if (dataset === 'dashboard') {
      if (!['reports:clinical', 'reports:finance', 'reports:pharmacy'].some((p) => user.permissions.includes(p))) throw new ForbiddenException('Accès réservé à la direction');
    } else if (!user.permissions.includes(need)) {
      throw new ForbiddenException(`Export « ${TITLE[dataset]} » : permission ${need} nécessaire`);
    }
    const { cur } = resolvePeriod(q.from, q.to);
    const sheets = dataset === 'dashboard' ? await this.dashboard(q, user) : [await this.dataset(dataset, cur)];
    const rows = sheets.reduce((s, x) => s + x.rows.length, 0);
    if (rows > MAX_ROWS) throw new BadRequestException(`Trop de lignes (${rows}) : réduisez la période (${MAX_ROWS} lignes au maximum)`);
    const format = q.format ?? 'xlsx';
    if (format === 'csv' && sheets.length > 1) throw new BadRequestException('Le tableau de bord contient plusieurs feuilles : exportez-le en xlsx');

    await this.audit.log({
      action: 'export', entity: dataset,
      purpose: `${TITLE[dataset]} du ${cur.from} au ${cur.to} (${rows} lignes, ${format})${purpose ? ` : ${purpose}` : ''}`.slice(0, 255),
    });
    const base = `${dataset}_${cur.from}_${cur.to}`;
    if (format === 'csv') {
      return { filename: `${base}.csv`, contentType: 'text/csv; charset=utf-8', body: toCsv(sheets[0]) };
    }
    return { filename: `${base}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: await toXlsx(sheets, `${TITLE[dataset]} — du ${fr(cur.from)} au ${fr(cur.to)}`) };
  }

  // ------------------------------------------------------------------
  private async dataset(d: Dataset, p: Period): Promise<Sheet> {
    const q = (sql: Prisma.Sql) => this.prisma.$queryRaw<Record<string, unknown>[]>(sql);
    switch (d) {
      case 'consultations':
        return { name: 'Consultations', columns: [
          { key: 'date', header: 'Date', width: 17 }, { key: 'patient_no', header: 'N° dossier', width: 17 }, { key: 'patient', header: 'Patient', width: 28 },
          { key: 'sex', header: 'Sexe', width: 6 }, { key: 'age', header: 'Âge', kind: 'int', width: 6 }, { key: 'doctor', header: 'Médecin', width: 26 },
          { key: 'type', header: 'Type', width: 12 }, { key: 'reason', header: 'Motif', width: 40 }, { key: 'dx_code', header: 'CIM-10', width: 9 },
          { key: 'dx_label', header: 'Diagnostic principal', width: 40 }, { key: 'status', header: 'Statut', width: 10 },
        ], rows: await q(Prisma.sql`
          SELECT ${fmt(Prisma.sql`c.started_at`)} AS date, p.patient_no, concat_ws(' ', p.last_name, p.first_name) AS patient, p.sex::text AS sex,
                 date_part('year', age(c.started_at::date, p.dob))::int AS age, concat_ws(' ', s.title, s.last_name, s.first_name) AS doctor,
                 c.consultation_type::text AS type, left(c.reason, 200) AS reason, dx.icd10_code AS dx_code, coalesce(i.label, dx.label) AS dx_label,
                 CASE c.status WHEN 'closed' THEN 'Clôturée' WHEN 'open' THEN 'En cours' ELSE c.status::text END AS status
          FROM consultations c JOIN patients p ON p.id = c.patient_id JOIN staff s ON s.id = c.staff_id
          LEFT JOIN consultation_diagnoses dx ON dx.consultation_id = c.id AND dx.is_primary LEFT JOIN icd10_codes i ON i.code = dx.icd10_code
          WHERE c.status <> 'cancelled' AND c.started_at >= ${p.start} AND c.started_at < ${p.end} ORDER BY c.started_at`) };
      case 'invoices':
        return { name: 'Factures', columns: [
          { key: 'invoice_no', header: 'N° facture', width: 17 }, { key: 'issued', header: 'Émise le', width: 17 }, { key: 'patient_no', header: 'N° dossier', width: 17 },
          { key: 'patient', header: 'Patient', width: 28 }, { key: 'status', header: 'Statut', width: 14 }, { key: 'subtotal', header: 'Sous-total', kind: 'money' },
          { key: 'discount', header: 'Remise', kind: 'money' }, { key: 'total', header: 'Total', kind: 'money' }, { key: 'insurer_share', header: 'Part assurance', kind: 'money' },
          { key: 'patient_share', header: 'Part patient', kind: 'money' }, { key: 'paid', header: 'Payé', kind: 'money' }, { key: 'balance', header: 'Reste dû', kind: 'money' },
          { key: 'insurer', header: 'Assurance', width: 22 }, { key: 'stay_no', header: 'Séjour', width: 15 },
        ], rows: await q(Prisma.sql`
          SELECT i.invoice_no, ${fmt(Prisma.sql`i.issued_at`)} AS issued, p.patient_no, coalesce(concat_ws(' ', p.last_name, p.first_name), 'Vente au comptoir') AS patient,
                 CASE i.status WHEN 'issued' THEN 'À payer' WHEN 'partially_paid' THEN 'Payée en partie' WHEN 'paid' THEN 'Payée' ELSE i.status::text END AS status,
                 i.subtotal::float8 AS subtotal, i.discount_amount::float8 AS discount, i.total::float8 AS total, i.insurer_share::float8 AS insurer_share,
                 i.patient_share::float8 AS patient_share, i.amount_paid::float8 AS paid, (i.patient_share - i.amount_paid)::float8 AS balance, ins.name AS insurer, st.stay_no
          FROM invoices i LEFT JOIN patients p ON p.id = i.patient_id LEFT JOIN patient_insurances pi ON pi.id = i.patient_insurance_id
          LEFT JOIN insurers ins ON ins.id = pi.insurer_id LEFT JOIN stays st ON st.id = i.stay_id
          WHERE i.kind = 'invoice' AND i.status NOT IN ('cancelled','draft') AND i.issued_at >= ${p.start} AND i.issued_at < ${p.end} ORDER BY i.issued_at`) };
      case 'payments':
        return { name: 'Paiements', columns: [
          { key: 'receipt_no', header: 'N° reçu', width: 17 }, { key: 'paid', header: 'Payé le', width: 17 }, { key: 'invoice_no', header: 'Facture', width: 17 },
          { key: 'patient', header: 'Patient', width: 28 }, { key: 'method', header: 'Moyen', width: 14 }, { key: 'amount', header: 'Montant', kind: 'money' },
          { key: 'refunded', header: 'Remboursé', kind: 'money' }, { key: 'phone', header: 'Téléphone payeur', width: 16 }, { key: 'ref', header: 'Référence', width: 24 },
          { key: 'cashier', header: 'Encaissé par', width: 26 },
        ], rows: (await q(Prisma.sql`
          SELECT pm.receipt_no, ${fmt(Prisma.sql`pm.paid_at`)} AS paid, i.invoice_no, coalesce(concat_ws(' ', p.last_name, p.first_name), 'Vente au comptoir') AS patient,
                 pm.method::text AS method, pm.amount::float8 AS amount, COALESCE((SELECT sum(amount) FROM refunds r WHERE r.payment_id = pm.id), 0)::float8 AS refunded,
                 pm.payer_phone AS phone, pm.provider_ref AS ref, u.email AS cashier
          FROM payments pm JOIN invoices i ON i.id = pm.invoice_id LEFT JOIN patients p ON p.id = i.patient_id LEFT JOIN users u ON u.id = pm.received_by
          WHERE pm.status IN ('succeeded','refunded') AND pm.paid_at >= ${p.start} AND pm.paid_at < ${p.end} ORDER BY pm.paid_at`))
          .map((r) => ({ ...r, method: METHOD[r.method as string] ?? r.method })) };
      case 'dispensations':
        return { name: 'Délivrances', columns: [
          { key: 'no', header: 'N° délivrance', width: 17 }, { key: 'date', header: 'Délivrée le', width: 17 }, { key: 'patient', header: 'Patient', width: 28 },
          { key: 'prescription_no', header: 'Ordonnance', width: 17 }, { key: 'drug', header: 'Médicament', width: 30 }, { key: 'batch', header: 'Lot', width: 16 },
          { key: 'expiry', header: 'Péremption', width: 11 }, { key: 'qty', header: 'Quantité', kind: 'int' }, { key: 'price', header: 'Prix unitaire', kind: 'money' },
          { key: 'amount', header: 'Montant', kind: 'money' }, { key: 'pharmacist', header: 'Pharmacien', width: 24 },
        ], rows: await q(Prisma.sql`
          SELECT d.dispensation_no AS no, ${fmt(Prisma.sql`d.dispensed_at`)} AS date, coalesce(concat_ws(' ', p.last_name, p.first_name), 'Vente au comptoir') AS patient,
                 pr.prescription_no, dr.name AS drug, b.batch_no AS batch, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry, l.quantity AS qty,
                 l.unit_price::float8 AS price, (l.quantity * l.unit_price)::float8 AS amount, concat_ws(' ', s.last_name, s.first_name) AS pharmacist
          FROM dispensations d JOIN dispensation_lines l ON l.dispensation_id = d.id JOIN drugs dr ON dr.id = l.drug_id JOIN stock_batches b ON b.id = l.batch_id
          LEFT JOIN patients p ON p.id = d.patient_id LEFT JOIN prescriptions pr ON pr.id = d.prescription_id LEFT JOIN staff s ON s.id = d.pharmacist_id
          WHERE d.status = 'dispensed' AND d.dispensed_at >= ${p.start} AND d.dispensed_at < ${p.end} ORDER BY d.dispensed_at`) };
      case 'stock-movements':
        return { name: 'Mouvements', columns: [
          { key: 'date', header: 'Date', width: 17 }, { key: 'code', header: 'Code', width: 10 }, { key: 'drug', header: 'Médicament', width: 30 },
          { key: 'batch', header: 'Lot', width: 16 }, { key: 'type', header: 'Type', width: 24 }, { key: 'qty', header: 'Quantité', kind: 'int' },
          { key: 'value', header: 'Valeur au coût', kind: 'money' }, { key: 'reason', header: 'Motif', width: 34 }, { key: 'user', header: 'Utilisateur', width: 26 },
        ], rows: (await q(Prisma.sql`
          SELECT ${fmt(Prisma.sql`m.performed_at`)} AS date, dr.code, dr.name AS drug, b.batch_no AS batch, m.movement_type::text AS type, m.quantity AS qty,
                 (m.quantity * b.unit_cost)::float8 AS value, m.reason, u.email AS "user"
          FROM stock_movements m JOIN stock_batches b ON b.id = m.batch_id JOIN drugs dr ON dr.id = b.drug_id LEFT JOIN users u ON u.id = m.performed_by
          WHERE m.performed_at >= ${p.start} AND m.performed_at < ${p.end} ORDER BY m.performed_at`))
          .map((r) => ({ ...r, type: MOVE[r.type as string] ?? r.type })) };
      case 'stock':
        return { name: 'Stock', columns: [
          { key: 'code', header: 'Code', width: 10 }, { key: 'drug', header: 'Médicament', width: 30 }, { key: 'dci', header: 'DCI', width: 24 },
          { key: 'batch', header: 'Lot', width: 16 }, { key: 'expiry', header: 'Péremption', width: 11 }, { key: 'on_hand', header: 'En stock', kind: 'int' },
          { key: 'reserved', header: 'Mis de côté', kind: 'int' }, { key: 'unit_cost', header: 'Coût unitaire', kind: 'money' }, { key: 'value', header: 'Valeur', kind: 'money' },
          { key: 'state', header: 'État', width: 12 }, { key: 'supplier', header: 'Fournisseur', width: 24 },
        ], rows: await q(Prisma.sql`
          SELECT dr.code, dr.name AS drug, dr.dci, b.batch_no AS batch, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry, b.qty_on_hand AS on_hand, b.qty_reserved AS reserved,
                 b.unit_cost::float8 AS unit_cost, (b.qty_on_hand * b.unit_cost)::float8 AS value,
                 CASE WHEN b.is_quarantined THEN 'Bloqué' WHEN b.expiry_date <= current_date THEN 'Périmé' WHEN b.expiry_date <= current_date + 90 THEN 'Expire < 90 j' ELSE 'Utilisable' END AS state,
                 su.name AS supplier
          FROM stock_batches b JOIN drugs dr ON dr.id = b.drug_id LEFT JOIN suppliers su ON su.id = b.supplier_id
          WHERE b.qty_on_hand > 0 ORDER BY dr.name, b.expiry_date`) };
      default:
        throw new BadRequestException('Export inconnu');
    }
  }

  /** Tableau de bord sur plusieurs feuilles, selon les droits de l'utilisateur. */
  private async dashboard(q: ExportQueryDto, user: AuthUser): Promise<Sheet[]> {
    const can = (p: string) => user.permissions.includes(p);
    const ov = await this.reports.overview(q, user) as Record<string, Record<string, { value: number | null; previous?: number | null; changePct?: number | null } | unknown>>;
    const LABEL: Record<string, string> = {
      patientsSeen: 'Patients vus', consultations: 'Consultations', newPatients: 'Nouveaux patients', appointments: 'Rendez-vous', noShowRatePct: 'Rendez-vous non honorés (%)',
      avgWaitMinutes: 'Attente moyenne (min)', labRequests: 'Demandes d\'analyses', labTurnaroundHours: 'Délai moyen du laboratoire (h)', imagingExams: 'Examens d\'imagerie',
      admissions: 'Admissions', avgLengthOfStayDays: 'Durée moyenne de séjour (j)', collectedNet: 'Encaissé net (Ar)', invoiced: 'Facturé (Ar)', insurerShare: 'Part des assurances (Ar)',
      discounts: 'Remises (Ar)', averageInvoice: 'Facture moyenne (Ar)',
    };
    const kpiRows = ['activity', 'finance'].flatMap((g) => Object.entries((ov[g] as Record<string, unknown>) ?? {})
      .filter(([k]) => LABEL[k])
      .map(([k, v]) => { const x = v as { value: number | null; previous?: number | null; changePct?: number | null }; return { indicator: LABEL[k], value: x.value, previous: x.previous ?? null, change: x.changePct ?? null }; }));
    const sheets: Sheet[] = [{
      name: 'Synthèse',
      columns: [{ key: 'indicator', header: 'Indicateur', width: 36 }, { key: 'value', header: 'Période', kind: 'number', width: 14 },
        { key: 'previous', header: 'Période précédente', kind: 'number', width: 18 }, { key: 'change', header: 'Évolution (%)', kind: 'pct', width: 14 }],
      rows: kpiRows,
    }];
    if (can('reports:clinical')) {
      const c = await this.reports.clinical(q);
      sheets.push(
        { name: 'Consultations par jour', columns: [{ key: 'day', header: 'Jour', width: 12 }, { key: 'consultations', header: 'Consultations', kind: 'int' }, { key: 'patients', header: 'Patients', kind: 'int' }], rows: c.consultationsPerDay },
        { name: 'Médecins', columns: [{ key: 'name', header: 'Médecin', width: 28 }, { key: 'specialty', header: 'Spécialité', width: 22 }, { key: 'consultations', header: 'Consultations', kind: 'int' }, { key: 'patients', header: 'Patients', kind: 'int' }, { key: 'avgMinutes', header: 'Durée moyenne (min)', kind: 'number', width: 18 }], rows: c.byDoctor },
        { name: 'Diagnostics', columns: [{ key: 'code', header: 'CIM-10', width: 9 }, { key: 'label', header: 'Diagnostic', width: 45 }, { key: 'count', header: 'Nombre', kind: 'int' }], rows: c.topDiagnoses },
        { name: 'Laboratoire', columns: [{ key: 'code', header: 'Code', width: 10 }, { key: 'name', header: 'Analyse', width: 32 }, { key: 'requests', header: 'Demandes', kind: 'int' }, { key: 'targetHours', header: 'Délai cible (h)', kind: 'int' }, { key: 'avgHours', header: 'Délai moyen (h)', kind: 'number' }, { key: 'onTimePct', header: 'Dans les délais (%)', kind: 'pct', width: 18 }], rows: c.laboratory.byTest },
      );
    }
    if (can('reports:finance')) {
      const f = await this.reports.finance(q);
      sheets.push(
        { name: 'Recettes par jour', columns: [{ key: 'day', header: 'Jour', width: 12 }, { key: 'collected', header: 'Encaissé', kind: 'money' }, { key: 'refunds', header: 'Remboursé', kind: 'money' }, { key: 'net', header: 'Net', kind: 'money' }], rows: f.collectedPerDay },
        { name: 'Moyens de paiement', columns: [{ key: 'label', header: 'Moyen', width: 18 }, { key: 'payments', header: 'Paiements', kind: 'int' }, { key: 'amount', header: 'Montant', kind: 'money' }, { key: 'sharePct', header: 'Part (%)', kind: 'pct' }], rows: f.byMethod },
        { name: 'Prestations', columns: [{ key: 'label', header: 'Type', width: 18 }, { key: 'amount', header: 'Facturé', kind: 'money' }, { key: 'sharePct', header: 'Part (%)', kind: 'pct' }], rows: f.invoicedByType },
        { name: 'Assurances à facturer', columns: [{ key: 'insurer', header: 'Assurance', width: 28 }, { key: 'invoices', header: 'Factures', kind: 'int' }, { key: 'amount', header: 'Montant dû', kind: 'money' }], rows: f.insurersToBill },
        { name: 'Impayés', columns: [{ key: 'invoiceNo', header: 'Facture', width: 17 }, { key: 'patient', header: 'Patient', width: 28 }, { key: 'phone', header: 'Téléphone', width: 15 }, { key: 'balance', header: 'Reste dû', kind: 'money' }, { key: 'days', header: 'Jours', kind: 'int' }], rows: f.outstanding.largest },
      );
    }
    if (can('reports:pharmacy')) {
      const ph = await this.reports.pharmacy(q);
      sheets.push(
        { name: 'Médicaments', columns: [{ key: 'code', header: 'Code', width: 10 }, { key: 'name', header: 'Médicament', width: 30 }, { key: 'quantity', header: 'Quantité', kind: 'int' }, { key: 'value', header: 'Valeur', kind: 'money' }], rows: ph.topDrugs },
        { name: 'À commander', columns: [{ key: 'code', header: 'Code', width: 10 }, { key: 'name', header: 'Médicament', width: 30 }, { key: 'available', header: 'Disponible', kind: 'int' }, { key: 'reorderLevel', header: 'Seuil', kind: 'int' }], rows: 'toReorder' in ph.stockNow ? ph.stockNow.toReorder : [] },
      );
    }
    return sheets;
  }

}

const fr = (d: string) => d.split('-').reverse().join('/');
const METHOD: Record<string, string> = { cash: 'Espèces', mvola: 'MVola', orange_money: 'Orange Money', airtel_money: 'Airtel Money', card: 'Carte bancaire', bank_transfer: 'Virement', cheque: 'Chèque' };
const MOVE: Record<string, string> = {
  receipt: 'Réception fournisseur', dispensation: 'Délivrance patient', administration: 'Administration (service)', return_patient: 'Retour patient', return_supplier: 'Retour fournisseur',
  transfer_in: 'Transfert entrant', transfer_out: 'Transfert sortant', expired_destruction: 'Destruction de périmés', loss: 'Perte ou casse', inventory_adjustment: 'Écart d\'inventaire',
};
