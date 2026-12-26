import { Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { normalizeMgMobile } from '../notifications/phone.js';

export interface Hit { id: string; title: string; subtitle: string; route: string; exact?: boolean }
export interface Group { type: string; label: string; items: Hit[] }

/** Documents numérotés : préfixe -> table, colonne, droits nécessaires, libellé. */
const DOCS: Record<string, { table: string; column: string; perms: string[]; type: string; label: string; route: string }> = {
  PAT: { table: 'patients', column: 'patient_no', perms: ['patients:read'], type: 'patients', label: 'Patients', route: '/patients' },
  FAC: { table: 'invoices', column: 'invoice_no', perms: ['billing:read'], type: 'invoices', label: 'Factures', route: '/billing/invoices' },
  REC: { table: 'payments', column: 'receipt_no', perms: ['billing:read'], type: 'payments', label: 'Reçus', route: '/billing/payments' },
  ORD: { table: 'prescriptions', column: 'prescription_no', perms: ['consultations:read', 'pharmacy:read'], type: 'prescriptions', label: 'Ordonnances', route: '/prescriptions' },
  LAB: { table: 'lab_requests', column: 'request_no', perms: ['lab:read'], type: 'lab_requests', label: 'Analyses', route: '/lab/requests' },
  IMG: { table: 'imaging_requests', column: 'request_no', perms: ['imaging:read'], type: 'imaging_requests', label: 'Imagerie', route: '/imaging/requests' },
  HOS: { table: 'stays', column: 'stay_no', perms: ['hospital:read'], type: 'stays', label: 'Séjours', route: '/hospital/stays' },
  DSP: { table: 'dispensations', column: 'dispensation_no', perms: ['pharmacy:read'], type: 'dispensations', label: 'Délivrances', route: '/pharmacy/dispensations' },
  CER: { table: 'medical_certificates', column: 'certificate_no', perms: ['consultations:read'], type: 'certificates', label: 'Certificats', route: '/certificates' },
};

const STATUS_FR: Record<string, string> = {
  draft: 'brouillon', issued: 'émise', partially_paid: 'payée en partie', paid: 'payée', cancelled: 'annulée', succeeded: 'encaissé', refunded: 'remboursé',
  active: 'à servir', partially_dispensed: 'servie en partie', dispensed: 'servie', expired: 'expirée', requested: 'demandée', in_progress: 'en cours',
  validated: 'validée', completed: 'terminée', scheduled: 'planifié', performed: 'réalisé', reported: 'compte rendu fait', admitted: 'hospitalisé',
  discharged: 'sorti', pending: 'en attente', prepared: 'préparée', delivered: 'remise',
};

/**
 * Recherche globale (barre de recherche, Ctrl + K) :
 *  - patients sans accents et tolérante aux fautes (nom, prénom, n° de dossier, téléphone, CIN) ;
 *  - numéros de documents reconnus (FAC-2026-001781, ou seulement 1781) ;
 *  - médicaments avec stock, personnel ;
 *  - chaque groupe n'apparaît que si l'utilisateur en a le droit ;
 *  - jamais de recherche dans les diagnostics ni dans le texte des consultations.
 */
@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  async search(raw: string, user: AuthUser, limit = 5) {
    const q = raw.trim().replace(/\s+/g, ' ');
    const can = (perms: string[]) => perms.some((p) => user.permissions.includes(p));
    const groups: Group[] = [];
    const digits = q.replace(/[\s.\-+]/g, '');
    const doc = /^([A-Za-z]{3})[-\s]?(?:(\d{4})[-\s]?)?(\d{1,6})$/.exec(q);
    const prefix = doc?.[1].toUpperCase();

    // 1. Numéro de document complet ou partiel
    if (doc && prefix && DOCS[prefix] && prefix !== 'PAT') {
      if (can(DOCS[prefix].perms)) {
        const items = await this.documents(prefix, doc[2], doc[3], limit);
        if (items.length) groups.push({ ...this.groupOf(prefix), items });
      }
    } else if (/^\d{3,6}$/.test(digits) && digits === q.replace(/\s/g, '')) {
      // 1781 : toutes les sortes de documents finissant par ce numéro
      for (const p of Object.keys(DOCS)) {
        if (p === 'PAT' || !can(DOCS[p].perms)) continue;
        const items = await this.documents(p, undefined, digits, 3);
        if (items.length) groups.push({ ...this.groupOf(p), items });
      }
    }

    // 2. Patients
    if (can(['patients:read']) && !(prefix && DOCS[prefix] && prefix !== 'PAT')) {
      const items = await this.patients(prefix === 'PAT' ? `${doc![2] ? `PAT-${doc![2]}` : ''}-${doc![3].padStart(6, '0')}` : q, digits, limit);
      if (items.length) groups.unshift({ type: 'patients', label: 'Patients', items });
    }

    // 3. Médicaments, 4. personnel (texte seulement)
    if (!doc && !/^\d+$/.test(digits) && q.length >= 2) {
      if (can(['pharmacy:read', 'prescriptions:create'])) {
        const items = await this.drugs(q, limit);
        if (items.length) groups.push({ type: 'drugs', label: 'Médicaments', items });
      }
      if (can(['admin:users'])) {
        const items = await this.staff(q, limit);
        if (items.length) groups.push({ type: 'staff', label: 'Personnel', items });
      }
    }
    return { query: q, total: groups.reduce((n, g) => n + g.items.length, 0), groups };
  }

  private groupOf(prefix: string) {
    return { type: DOCS[prefix].type, label: DOCS[prefix].label };
  }

  private async documents(prefix: string, year: string | undefined, num: string, limit: number): Promise<Hit[]> {
    const d = DOCS[prefix];
    const exact = year ? `${prefix}-${year}-${num.padStart(6, '0')}` : null;
    const suffix = `%-${num.padStart(Math.max(num.length, 6), '0')}`;
    const pattern = year ? `${prefix}-${year}-%${num}` : `${prefix}-%${num}`;
    // Le reçu n'a pas de patient : on passe par sa facture
    const patientJoin = prefix === 'REC'
      ? Prisma.sql`LEFT JOIN invoices i ON i.id = t.invoice_id LEFT JOIN patients p ON p.id = i.patient_id`
      : prefix === 'PAT' ? Prisma.sql`LEFT JOIN patients p ON p.id = t.id` : Prisma.sql`LEFT JOIN patients p ON p.id = t.patient_id`;
    const status = prefix === 'PAT' || prefix === 'CER' ? Prisma.sql`NULL::text` : Prisma.sql`t.status::text`;
    const rows = await this.prisma.$queryRaw<{ id: string; no: string; status: string | null; patient: string | null; patient_no: string | null }[]>`
      SELECT t.id, t.${Prisma.raw(d.column)} AS no, ${status} AS status,
             p.last_name || ' ' || p.first_name AS patient, p.patient_no
        FROM ${Prisma.raw(d.table)} t ${patientJoin}
       WHERE t.${Prisma.raw(d.column)} = ${exact ?? ''} OR t.${Prisma.raw(d.column)} LIKE ${year ? pattern : suffix}
          OR (${!year} AND t.${Prisma.raw(d.column)} LIKE ${pattern})
       ORDER BY (t.${Prisma.raw(d.column)} = ${exact ?? ''}) DESC, (t.${Prisma.raw(d.column)} LIKE ${suffix}) DESC, t.${Prisma.raw(d.column)} DESC
       LIMIT ${limit}`;
    return rows.map((r) => ({
      id: r.id, title: r.no, exact: r.no === exact || r.no.endsWith(`-${num.padStart(6, '0')}`),
      subtitle: [r.patient && `${r.patient} (${r.patient_no})`, r.status && STATUS_FR[r.status] ? STATUS_FR[r.status] : r.status].filter(Boolean).join(' · '),
      route: `${d.route}/${r.id}`,
    }));
  }

  private async patients(q: string, digits: string, limit: number): Promise<Hit[]> {
    const phone = normalizeMgMobile(digits);
    const isDigits = /^\d{4,}$/.test(digits);
    const tokens = q.toLowerCase().split(' ').filter((t) => t.length >= 2).slice(0, 4);
    const text = q.toLowerCase();
    const name = Prisma.sql`lower(f_unaccent(p.last_name || ' ' || p.first_name))`;
    const tokenMatch = tokens.length
      ? Prisma.join(tokens.map((t) => Prisma.sql`${name} LIKE '%' || lower(f_unaccent(${t})) || '%'`), ' AND ')
      : Prisma.sql`false`;
    const rows = await this.prisma.$queryRaw<{ id: string; patient_no: string; last_name: string; first_name: string; dob: Date | null; sex: string; phone: string | null; score: number }[]>`
      SELECT p.id, p.patient_no, p.last_name, p.first_name, p.dob, p.sex::text, p.phone,
             GREATEST(similarity(${name}, lower(f_unaccent(${text}))), word_similarity(lower(f_unaccent(${text})), ${name}),
                      CASE WHEN ${tokenMatch} THEN 1 ELSE 0 END,
                      CASE WHEN p.patient_no ILIKE ${'%' + q} OR (${!!phone} AND p.phone = ${phone ?? ''}) OR (${isDigits} AND p.national_id LIKE ${digits + '%'}) THEN 2 ELSE 0 END)::float AS score
        FROM patients p
       WHERE p.deleted_at IS NULL AND (
             (${tokenMatch})
          OR (${!isDigits && text.length >= 3} AND (${name} % lower(f_unaccent(${text})) OR word_similarity(lower(f_unaccent(${text})), ${name}) > 0.45))
          OR p.patient_no ILIKE ${'%' + q}
          OR (${!!phone} AND (p.phone = ${phone ?? ''} OR p.phone_alt = ${phone ?? ''}))
          OR (${isDigits && digits.length >= 6} AND (replace(p.phone, ' ', '') LIKE ${'%' + digits.slice(-9)} OR p.national_id LIKE ${digits + '%'})))
       ORDER BY score DESC, p.last_name, p.first_name
       LIMIT ${limit}`;
    const today = new Date();
    return rows.map((r) => {
      const age = r.dob ? Math.floor((today.getTime() - r.dob.getTime()) / (365.25 * 86_400_000)) : null;
      return {
        id: r.id, title: `${r.last_name} ${r.first_name}`, exact: r.score >= 2,
        subtitle: [r.patient_no, age !== null ? `${age} ans` : null, r.sex === 'F' ? 'F' : r.sex === 'M' ? 'M' : null, r.phone].filter(Boolean).join(' · '),
        route: `/patients/${r.id}`,
      };
    });
  }

  private async drugs(q: string, limit: number): Promise<Hit[]> {
    const rows = await this.prisma.$queryRaw<{ id: string; code: string; name: string; form: string | null; available: number; unit: string | null }[]>`
      SELECT d.id, d.code, d.name, d.form, d.dispensing_unit AS unit,
             COALESCE((SELECT sum(GREATEST(b.qty_on_hand - b.qty_reserved, 0)) FROM stock_batches b
                        WHERE b.drug_id = d.id AND NOT b.is_quarantined AND b.expiry_date > CURRENT_DATE), 0)::int AS available
        FROM drugs d
       WHERE d.is_active AND (lower(f_unaccent(d.name)) LIKE '%' || lower(f_unaccent(${q})) || '%'
          OR lower(f_unaccent(coalesce(d.dci, ''))) LIKE '%' || lower(f_unaccent(${q})) || '%' OR d.code ILIKE ${q + '%'}
          OR (${q.length >= 4} AND lower(f_unaccent(d.name)) % lower(f_unaccent(${q}))))
       ORDER BY (lower(f_unaccent(d.name)) LIKE lower(f_unaccent(${q})) || '%') DESC, similarity(lower(f_unaccent(d.name)), lower(f_unaccent(${q}))) DESC
       LIMIT ${limit}`;
    return rows.map((r) => ({
      id: r.id, title: r.name, route: `/pharmacy/drugs/${r.id}`,
      subtitle: [r.code, r.form, r.available > 0 ? `${r.available} ${r.unit ?? ''} en stock`.trim() : 'rupture de stock'].filter(Boolean).join(' · '),
    }));
  }

  private async staff(q: string, limit: number): Promise<Hit[]> {
    const name = Prisma.sql`lower(f_unaccent(s.last_name || ' ' || s.first_name))`;
    const rows = await this.prisma.$queryRaw<{ id: string; last_name: string; first_name: string; title: string | null; specialty: string | null; email: string | null; active: boolean }[]>`
      SELECT s.id, s.last_name, s.first_name, s.title, sp.name AS specialty, u.email::text AS email, s.is_active AS active
        FROM staff s LEFT JOIN specialties sp ON sp.id = s.specialty_id LEFT JOIN users u ON u.id = s.user_id
       WHERE s.deleted_at IS NULL AND (${name} LIKE '%' || lower(f_unaccent(${q})) || '%' OR (${q.length >= 4} AND ${name} % lower(f_unaccent(${q})))
          OR u.email ILIKE ${q + '%'})
       ORDER BY similarity(${name}, lower(f_unaccent(${q}))) DESC
       LIMIT ${limit}`;
    return rows.map((r) => ({
      id: r.id, title: `${r.title ? r.title + ' ' : ''}${r.last_name} ${r.first_name}`, route: `/admin/staff/${r.id}`,
      subtitle: [r.specialty, r.email, r.active ? null : 'inactif'].filter(Boolean).join(' · '),
    }));
  }
}
