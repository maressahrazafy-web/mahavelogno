import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth.types.js';
import { DocumentsService } from './documents.service.js';
import type { PrintKind } from './dto.js';

type PDF = InstanceType<typeof PDFDocument>;
const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Number(d));
/** Montant « 12 500 Ar » (espaces simples : la police standard du PDF n'a pas l'espace fine). */
const ar = (x: Prisma.Decimal | number | null | undefined) => `${Math.round(num(x)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} Ar`;
const local = (d: Date) => new Date(d.getTime() + 3 * 3_600_000).toISOString();
const dateFr = (d: Date | null | undefined) => (d ? local(d).slice(0, 10).split('-').reverse().join('/') : '');
const dateTimeFr = (d: Date | null | undefined) => (d ? `${dateFr(d)} à ${local(d).slice(11, 16)}` : '');
const age = (dob: Date) => { const n = new Date(); let a = n.getFullYear() - dob.getFullYear(); if (n < new Date(n.getFullYear(), dob.getMonth(), dob.getDate())) a--; return a; };
const staffName = (s: { title: string | null; lastName: string; firstName: string } | null | undefined) => (s ? `${s.title ? `${s.title} ` : ''}${s.lastName} ${s.firstName}` : '');
const clean = (t: string | null | undefined) => (t ?? '').replace(/[\u202f\u00a0]/g, ' ').replace(/[–—]/g, '-').replace(/[→]/g, '->').replace(/[≤]/g, '<=').replace(/[≥]/g, '>=');

/** Permissions acceptées pour chaque document imprimé (l'une suffit). */
const ACCESS: Record<PrintKind, string[]> = {
  prescription: ['consultations:read', 'pharmacy:read'], certificate: ['consultations:read'], 'lab-results': ['lab:read'],
  'imaging-report': ['imaging:read'], 'discharge-letter': ['hospital:read'], invoice: ['billing:read'], receipt: ['billing:read'],
  'purchase-order': ['pharmacy:order', 'procurement:approve'],
};
const CATEGORY: Record<PrintKind, string> = {
  prescription: 'prescription', certificate: 'certificate', 'lab-results': 'lab_report', 'imaging-report': 'imaging_report',
  'discharge-letter': 'discharge_letter', invoice: 'invoice', receipt: 'receipt', 'purchase-order': 'other',
};
const OWNER: Record<PrintKind, string | null> = {
  prescription: 'prescription', certificate: null, 'lab-results': 'lab_request', 'imaging-report': 'imaging_request',
  'discharge-letter': 'stay', invoice: 'invoice', receipt: null, 'purchase-order': null,
};
const CERT_FR: Record<string, string> = { sick_leave: 'CERTIFICAT D\'ARRÊT DE TRAVAIL', fitness: 'CERTIFICAT D\'APTITUDE', medical: 'CERTIFICAT MÉDICAL', school: 'CERTIFICAT MÉDICAL (SCOLAIRE)', sport: 'CERTIFICAT DE NON CONTRE-INDICATION AU SPORT', death: 'CERTIFICAT DE DÉCÈS', other: 'CERTIFICAT MÉDICAL' };
const FLAG_FR: Record<string, string> = { low: 'Bas', high: 'Élevé', critical_low: 'CRITIQUE', critical_high: 'CRITIQUE', abnormal: 'Anormal', normal: '' };
const METHOD_FR: Record<string, string> = { cash: 'Espèces', mvola: 'MVola', orange_money: 'Orange Money', airtel_money: 'Airtel Money', card: 'Carte bancaire', bank_transfer: 'Virement', cheque: 'Chèque' };
const DISCHARGE_FR: Record<string, string> = { home: 'Retour à domicile', transfer_out: 'Transfert vers un autre établissement', against_medical_advice: 'Sortie contre avis médical', deceased: 'Décès', escaped: 'Fugue' };
const ROUTE_FR: Record<string, string> = { oral: 'voie orale', iv: 'intraveineuse', im: 'intramusculaire', sc: 'sous-cutanée', topical: 'application locale', rectal: 'voie rectale', inhaled: 'inhalation', ophthalmic: 'collyre', otic: 'gouttes auriculaires', nasal: 'voie nasale', vaginal: 'voie vaginale', sublingual: 'sublinguale', other: '' };

interface PatientLike { lastName: string; firstName: string; patientNo: string; dob: Date; sex: string; phone?: string | null }
interface Col { header: string; width: number; align?: 'left' | 'right' | 'center' }

/**
 * Mise en page commune : en-tête de l'établissement, titre, encadré patient,
 * tableaux, signature, pied de page numéroté.
 */
class Page {
  readonly doc: PDF;
  private readonly chunks: Buffer[] = [];
  private readonly left = 50;
  private readonly width = 495;

  constructor(private readonly facility: { name: string; address: string | null; city: string | null; phone: string | null; email: string | null }, title: string, private readonly reference: string) {
    this.doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true, info: { Title: `${title} ${reference}`, Author: facility.name, Creator: 'Mahavelogno HIS' } });
    this.doc.on('data', (c: Buffer) => this.chunks.push(c));
    this.header();
    this.doc.moveDown(1.2).font('Helvetica-Bold').fontSize(15).fillColor('#1F5F8B').text(clean(title), { align: 'center' });
    this.doc.font('Helvetica').fontSize(10).fillColor('#444').text(clean(reference), { align: 'center' }).fillColor('black').moveDown(0.8);
  }

  private header() {
    const d = this.doc, f = this.facility;
    d.font('Helvetica-Bold').fontSize(13).fillColor('#1F5F8B').text(clean(f.name), this.left, 45);
    d.font('Helvetica').fontSize(8.5).fillColor('#444').text(clean([f.address, f.city].filter(Boolean).join(', ')));
    d.text(clean([f.phone && `Tél. ${f.phone}`, f.email].filter(Boolean).join('  -  ')));
    d.moveTo(this.left, d.y + 6).lineTo(this.left + this.width, d.y + 6).lineWidth(1).strokeColor('#1F5F8B').stroke();
    d.fillColor('black').strokeColor('black').moveDown(0.6);
  }

  patient(p: PatientLike, extra: [string, string][] = []) {
    const d = this.doc, y = d.y;
    const rows: [string, string][] = [
      ['Patient', `${p.lastName} ${p.firstName}`], ['N° de dossier', p.patientNo],
      ['Âge / sexe', `${age(p.dob)} ans  -  ${p.sex === 'F' ? 'Féminin' : p.sex === 'M' ? 'Masculin' : 'Autre'}`], ...extra,
    ];
    const h = 14 * rows.length + 10;
    d.roundedRect(this.left, y, this.width, h, 4).fillAndStroke('#F3F7FA', '#C9D8E3').fillColor('black');
    rows.forEach(([k, v], i) => {
      d.font('Helvetica').fontSize(9).fillColor('#555').text(clean(k), this.left + 10, y + 6 + i * 14, { width: 110 });
      d.font('Helvetica-Bold').fillColor('black').text(clean(v), this.left + 125, y + 6 + i * 14, { width: this.width - 135 });
    });
    d.y = y + h + 12;
    d.x = this.left;
    return this;
  }

  /** Encadré d'informations (fournisseur, références…). */
  box(rows: [string, string][]) {
    const d = this.doc, y = d.y;
    const h = 14 * rows.length + 10;
    d.roundedRect(this.left, y, this.width, h, 4).fillAndStroke('#F3F7FA', '#C9D8E3').fillColor('black');
    rows.forEach(([k, v], i) => {
      d.font('Helvetica').fontSize(9).fillColor('#555').text(clean(k), this.left + 10, y + 6 + i * 14, { width: 110 });
      d.font('Helvetica-Bold').fillColor('black').text(clean(v), this.left + 125, y + 6 + i * 14, { width: this.width - 135 });
    });
    d.y = y + h + 12;
    d.x = this.left;
    return this;
  }

  label(text: string) {
    this.space(40);
    this.doc.moveDown(0.4).font('Helvetica-Bold').fontSize(10.5).fillColor('#1F5F8B').text(clean(text), this.left).fillColor('black').moveDown(0.2);
    return this;
  }

  text(t: string | null | undefined, opts: { bold?: boolean; size?: number; color?: string } = {}) {
    if (!t) return this;
    this.space(30);
    this.doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size ?? 10).fillColor(opts.color ?? 'black').text(clean(t), this.left, undefined, { width: this.width, align: 'left' });
    this.doc.fillColor('black');
    return this;
  }

  table(cols: Col[], rows: (string | number | null)[][], opts: { boldRows?: number[]; redRows?: number[] } = {}) {
    const d = this.doc;
    const draw = (cells: (string | number | null)[], bold: boolean, fill?: string, color = 'black') => {
      d.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9);
      const h = Math.max(...cells.map((c, i) => d.heightOfString(clean(String(c ?? '')), { width: cols[i].width - 8 }))) + 8;
      this.space(h + 4);
      const y = d.y;
      if (fill) d.rect(this.left, y, this.width, h).fill(fill);
      let x = this.left;
      cells.forEach((c, i) => {
        d.fillColor(color).font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(9)
          .text(clean(String(c ?? '')), x + 4, y + 4, { width: cols[i].width - 8, align: cols[i].align ?? 'left' });
        x += cols[i].width;
      });
      d.moveTo(this.left, y + h).lineTo(this.left + this.width, y + h).lineWidth(0.4).strokeColor('#D5DDE3').stroke();
      d.fillColor('black').strokeColor('black');
      d.y = y + h;
    };
    draw(cols.map((c) => c.header), true, '#E4EDF3');
    rows.forEach((r, i) => draw(r, !!opts.boldRows?.includes(i), undefined, opts.redRows?.includes(i) ? '#B00020' : 'black'));
    d.x = this.left;
    d.moveDown(0.6);
    return this;
  }

  totals(lines: [string, string, boolean?][]) {
    const d = this.doc;
    for (const [k, v, bold] of lines) {
      this.space(16);
      const y = d.y;
      d.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 10.5 : 9.5);
      d.text(clean(k), this.left + 250, y, { width: 140, align: 'right' });
      d.text(clean(v), this.left + 395, y, { width: 100, align: 'right' });
      d.y = y + (bold ? 16 : 14);
    }
    d.x = this.left;
    d.moveDown(0.5);
    return this;
  }

  signature(name: string, detail?: string) {
    this.space(90);
    const d = this.doc;
    d.moveDown(1.5).font('Helvetica').fontSize(9.5).text(`Fait à ${clean(this.facility.city ?? '')}, le ${dateFr(new Date())}`, this.left + 270, undefined, { width: 225 });
    d.moveDown(0.3).font('Helvetica-Bold').text(clean(name), { width: 225 });
    if (detail) d.font('Helvetica').fontSize(8.5).fillColor('#555').text(clean(detail), { width: 225 }).fillColor('black');
    d.moveDown(2.5).fontSize(8).fillColor('#888').text('Signature et cachet', { width: 225 }).fillColor('black');
    d.x = this.left;
    return this;
  }

  private space(h: number) {
    if (this.doc.y + h > this.doc.page.height - 70) { this.doc.addPage(); this.header(); }
  }

  async finish(): Promise<Buffer> {
    const d = this.doc;
    const range = d.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      d.switchToPage(range.start + i);
      d.font('Helvetica').fontSize(7.5).fillColor('#888')
        .text(`${clean(this.reference)}  -  document produit le ${dateTimeFr(new Date())}  -  page ${i + 1} / ${range.count}`, 50, d.page.height - 40, { width: 495, align: 'center', lineBreak: false });
    }
    return new Promise((resolve) => { d.on('end', () => resolve(Buffer.concat(this.chunks))); d.end(); });
  }
}

/** Documents officiels en PDF : ordonnance, certificat, résultats, compte rendu, lettre de sortie, facture, reçu. */
@Injectable()
export class PdfService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly documents: DocumentsService) {}

  async print(kind: PrintKind, id: string, user: AuthUser, archive: boolean) {
    if (!ACCESS[kind].some((p) => user.permissions.includes(p))) throw new ForbiddenException(`Accès refusé : permission ${ACCESS[kind].join(' ou ')} nécessaire`);
    if (archive && !user.permissions.includes('documents:upload')) throw new ForbiddenException('Classer une copie dans le dossier exige la permission documents:upload');
    const facility = (await this.prisma.facility.findFirst({ where: { isActive: true } }))!;
    const { buf, patientId, name } = await this.build(kind, id, facility);
    await this.audit.log({ action: 'print', entity: kind, entityId: id, patientId: patientId ?? undefined, purpose: `Impression : ${name}` });
    let documentId: string | null = null;
    if (archive) {
      const d = await this.documents.store(buf, { category: CATEGORY[kind], patientId, ownerType: OWNER[kind], ownerId: OWNER[kind] ? id : null, fileName: name, mimeType: 'application/pdf' }, user);
      documentId = d.id;
    }
    return { buf, fileName: name, documentId };
  }

  /**
   * PDF pour une pièce jointe d'e-mail (envoi automatique, sans utilisateur connecté).
   * Réservé au reçu, à la facture et au bon de commande : jamais de document médical par e-mail.
   */
  async renderForEmail(kind: 'receipt' | 'invoice' | 'purchase-order', id: string) {
    const facility = (await this.prisma.facility.findFirst({ where: { isActive: true } }))!;
    const { buf, name } = await this.build(kind, id, facility);
    return { buf, fileName: name };
  }

  private async build(kind: PrintKind, id: string, f: Parameters<typeof this.prescription>[1]) {
    switch (kind) {
      case 'prescription': return this.prescription(id, f);
      case 'certificate': return this.certificate(id, f);
      case 'lab-results': return this.labResults(id, f);
      case 'imaging-report': return this.imagingReport(id, f);
      case 'discharge-letter': return this.dischargeLetter(id, f);
      case 'invoice': return this.invoice(id, f);
      case 'receipt': return this.receipt(id, f);
      case 'purchase-order': return this.purchaseOrder(id, f);
    }
  }

  private async prescription(id: string, f: { name: string; address: string | null; city: string | null; phone: string | null; email: string | null }) {
    const p = await this.prisma.prescription.findUnique({
      where: { id },
      include: { patient: true, prescriber: { include: { specialty: true } }, prescriptionLines: { include: { drug: true }, orderBy: { position: 'asc' } } },
    });
    if (!p) throw new NotFoundException('Ordonnance introuvable');
    if (p.status === 'cancelled') throw new ConflictException('Cette ordonnance a été annulée');
    const weight = await this.prisma.vital.findFirst({ where: { patientId: p.patientId, weightKg: { not: null }, measuredAt: { gte: new Date(Date.now() - 30 * 86_400_000) } }, orderBy: { measuredAt: 'desc' } });
    const pg = new Page(f, p.stayId ? 'ORDONNANCE HOSPITALIÈRE' : 'ORDONNANCE', `N° ${p.prescriptionNo} du ${dateFr(p.issuedAt)}`)
      .patient(p.patient, weight ? [['Poids', `${num(weight.weightKg)} kg (le ${dateFr(weight.measuredAt)})`]] : []);
    p.prescriptionLines.forEach((l, i) => {
      pg.text(`${i + 1}.  ${l.drug.name.toUpperCase()}${l.drug.strength && !l.drug.name.includes(l.drug.strength) ? ` ${l.drug.strength}` : ''}  (${l.drug.form})   -   Quantité : ${num(l.quantity)} ${l.drug.dispensingUnit}(s)`, { bold: true });
      pg.text(`      ${[l.dose, l.frequency, l.durationDays ? `pendant ${l.durationDays} jour${l.durationDays > 1 ? 's' : ''}` : null, l.isPrn ? 'si besoin' : null, ROUTE_FR[l.route] || null].filter(Boolean).join(', ')}${l.instructions ? `. ${l.instructions}` : ''}`);
      if (!l.isSubstitutable) pg.text('      Non substituable', { size: 8.5, color: '#B00020' });
      pg.doc.moveDown(0.4);
    });
    if (p.notes) pg.label('Remarques').text(p.notes);
    if (p.validUntil) pg.text(`Ordonnance valable jusqu'au ${dateFr(p.validUntil)}.`, { size: 8.5, color: '#555' });
    pg.signature(staffName(p.prescriber), [p.prescriber.specialty?.name, p.prescriber.licenseNo && `N° d'ordre ${p.prescriber.licenseNo}`].filter(Boolean).join('  -  '));
    return { buf: await pg.finish(), patientId: p.patientId, name: `ordonnance_${p.prescriptionNo}.pdf` };
  }

  private async certificate(id: string, f: Parameters<typeof this.prescription>[1]) {
    const c = await this.prisma.medicalCertificate.findUnique({ where: { id }, include: { patient: true, issuedByStaff: { include: { specialty: true } } } });
    if (!c) throw new NotFoundException('Certificat introuvable');
    const pg = new Page(f, CERT_FR[c.certificateType] ?? 'CERTIFICAT MÉDICAL', `N° ${c.certificateNo} du ${dateFr(c.issuedAt)}`).patient(c.patient);
    pg.doc.moveDown(0.5);
    pg.text(c.content, { size: 11 });
    if (c.restDays) pg.doc.moveDown(0.5), pg.text(`Repos de ${c.restDays} jour${c.restDays > 1 ? 's' : ''}${c.validFrom ? `, du ${dateFr(c.validFrom)}` : ''}${c.validTo ? ` au ${dateFr(c.validTo)} inclus` : ''}.`, { bold: true });
    pg.text('Certificat établi à la demande de l\'intéressé(e) et remis en main propre pour faire valoir ce que de droit.', { size: 9, color: '#555' });
    pg.signature(staffName(c.issuedByStaff), [c.issuedByStaff.specialty?.name, c.issuedByStaff.licenseNo && `N° d'ordre ${c.issuedByStaff.licenseNo}`].filter(Boolean).join('  -  '));
    return { buf: await pg.finish(), patientId: c.patientId, name: `certificat_${c.certificateNo}.pdf` };
  }

  private async labResults(id: string, f: Parameters<typeof this.prescription>[1]) {
    const r = await this.prisma.labRequest.findUnique({
      where: { id },
      include: {
        patient: true, requestedByStaff: true,
        labSamples: true,
        labRequestItems: { include: { test: true, labResults: { where: { status: 'validated' }, include: { test: true, validatedByStaff: true } } } },
      },
    });
    if (!r) throw new NotFoundException('Demande d\'analyses introuvable');
    const results = r.labRequestItems.flatMap((i) => i.labResults.map((x) => ({ item: i, x })));
    if (!results.length) throw new ConflictException('Aucun résultat validé : le compte rendu ne peut pas encore être imprimé');
    const sample = r.labSamples.filter((s) => s.status !== 'rejected').sort((a, b) => +a.collectedAt - +b.collectedAt)[0];
    const pg = new Page(f, 'RÉSULTATS D\'ANALYSES', `Demande ${r.requestNo} du ${dateFr(r.requestedAt)}`).patient(r.patient, [
      ['Prescripteur', staffName(r.requestedByStaff)], ...(sample ? [['Prélèvement', dateTimeFr(sample.collectedAt)] as [string, string]] : []),
    ]);
    const rows: (string | null)[][] = [], red: number[] = [], bold: number[] = [];
    for (const item of r.labRequestItems) {
      if (!item.labResults.length) continue;
      const panel = item.labResults.some((x) => x.testId !== item.testId);
      if (panel) { bold.push(rows.length); rows.push([item.test.name, '', '', '', '']); }
      for (const x of item.labResults.sort((a, b) => a.test.displayOrder - b.test.displayOrder)) {
        if (x.flag && x.flag.startsWith('critical')) red.push(rows.length);
        rows.push([`${panel ? '   ' : ''}${x.test.name}`, x.valueNumeric != null ? num(x.valueNumeric).toString().replace('.', ',') : x.valueText, x.unit, x.refText, FLAG_FR[x.flag ?? ''] ?? '']);
      }
    }
    pg.table([{ header: 'Analyse', width: 175 }, { header: 'Résultat', width: 80, align: 'right' }, { header: 'Unité', width: 60 }, { header: 'Valeurs de référence', width: 115 }, { header: 'Alerte', width: 65 }], rows, { redRows: red, boldRows: bold });
    const pending = r.labRequestItems.filter((i) => i.status !== 'validated' && i.status !== 'cancelled').length;
    if (pending) pg.text(`Résultats partiels : ${pending} analyse(s) encore en cours.`, { bold: true, color: '#B00020' });
    const v = results.map((x) => x.x).sort((a, b) => +(b.validatedAt ?? 0) - +(a.validatedAt ?? 0))[0];
    pg.signature(staffName(v.validatedByStaff), `Biologiste  -  validé le ${dateTimeFr(v.validatedAt)}`);
    return { buf: await pg.finish(), patientId: r.patientId, name: `resultats_${r.requestNo}.pdf` };
  }

  private async imagingReport(id: string, f: Parameters<typeof this.prescription>[1]) {
    const r = await this.prisma.imagingRequest.findUnique({ where: { id }, include: { patient: true, exam: true, requestedByStaff: true, imagingReport: { include: { reportedByStaff: true } } } });
    if (!r) throw new NotFoundException('Demande d\'imagerie introuvable');
    if (!r.imagingReport?.isFinal) throw new ConflictException('Le compte rendu n\'est pas encore définitif');
    const rep = r.imagingReport;
    const pg = new Page(f, 'COMPTE RENDU D\'IMAGERIE', `${r.exam.name}  -  ${r.requestNo}`).patient(r.patient, [
      ['Prescripteur', staffName(r.requestedByStaff)], ['Examen réalisé le', dateTimeFr(r.performedAt)],
    ]);
    if (r.clinicalInfo) pg.label('Renseignements cliniques').text(r.clinicalInfo);
    if (rep.technique) pg.label('Technique').text(rep.technique);
    pg.label('Résultats').text(rep.findings);
    pg.label('Conclusion').text(rep.conclusion, { bold: true });
    pg.signature(staffName(rep.reportedByStaff), `Compte rendu définitif du ${dateTimeFr(rep.finalizedAt)}`);
    return { buf: await pg.finish(), patientId: r.patientId, name: `compte-rendu_${r.requestNo}.pdf` };
  }

  private async dischargeLetter(id: string, f: Parameters<typeof this.prescription>[1]) {
    const s = await this.prisma.stay.findUnique({ where: { id }, include: { patient: true, department: true, attendingDoctor: { include: { specialty: true } }, dischargedByStaff: { include: { specialty: true } } } });
    if (!s) throw new NotFoundException('Séjour introuvable');
    if (s.status !== 'discharged') throw new ConflictException('Le patient n\'est pas encore sorti : la lettre de sortie n\'existe pas');
    const pg = new Page(f, 'LETTRE DE SORTIE', `Séjour ${s.stayNo}`).patient(s.patient, [
      ['Service', s.department?.name ?? ''], ['Entrée', dateTimeFr(s.admittedAt)], ['Sortie', `${dateTimeFr(s.dischargedAt)}  -  ${DISCHARGE_FR[s.dischargeType ?? ''] ?? ''}`],
      ['Médecin responsable', staffName(s.attendingDoctor)],
    ]);
    pg.label('Motif d\'hospitalisation').text(s.reason);
    pg.label('Évolution, traitement de sortie et suivi').text(s.dischargeSummary);
    const doc = s.dischargedByStaff ?? s.attendingDoctor;
    pg.signature(staffName(doc), [doc?.specialty?.name, doc?.licenseNo && `N° d'ordre ${doc.licenseNo}`].filter(Boolean).join('  -  '));
    return { buf: await pg.finish(), patientId: s.patientId, name: `lettre-de-sortie_${s.stayNo}.pdf` };
  }

  private async invoice(id: string, f: Parameters<typeof this.prescription>[1]) {
    const i = await this.prisma.invoice.findUnique({
      where: { id },
      include: { patient: true, patientInsurance: { include: { insurer: true } }, invoiceLines: { orderBy: { id: 'asc' } }, payments: { where: { status: { in: ['succeeded', 'refunded'] } }, include: { refunds: true }, orderBy: { paidAt: 'asc' } } },
    });
    if (!i) throw new NotFoundException('Facture introuvable');
    if (i.status === 'draft') throw new ConflictException('Facture provisoire : elle sera imprimable une fois émise (à la sortie pour un séjour)');
    const pg = new Page(f, i.status === 'cancelled' ? 'FACTURE (ANNULÉE)' : 'FACTURE', `N° ${i.invoiceNo} du ${dateFr(i.issuedAt)}`);
    if (i.patient) pg.patient(i.patient, i.patientInsurance ? [['Assurance', `${i.patientInsurance.insurer.name}  -  ${num(i.patientInsurance.coveragePct)} %`]] : []);
    else pg.text('Vente au comptoir', { bold: true });
    pg.table([{ header: 'Désignation', width: 255 }, { header: 'Qté', width: 50, align: 'right' }, { header: 'Prix unitaire', width: 90, align: 'right' }, { header: 'Montant', width: 100, align: 'right' }],
      i.invoiceLines.map((l) => [l.description, num(l.quantity).toString(), ar(l.unitPrice), ar(l.lineTotal)]));
    const paid = num(i.amountPaid);
    pg.totals([
      ['Sous-total', ar(i.subtotal)], ...(num(i.discountAmount) ? [[`Remise${i.discountReason ? ` (${i.discountReason})` : ''}`, `- ${ar(i.discountAmount)}`] as [string, string]] : []),
      ['Total', ar(i.total), true], ...(num(i.insurerShare) ? [['Part assurance', ar(i.insurerShare)] as [string, string]] : []),
      ['Part patient', ar(i.patientShare), true], ['Déjà payé', ar(paid)], ['Reste à payer', ar(num(i.patientShare) - paid), true],
    ]);
    if (i.payments.length) {
      pg.label('Paiements');
      pg.table([{ header: 'Reçu', width: 120 }, { header: 'Date', width: 120 }, { header: 'Moyen', width: 130 }, { header: 'Montant', width: 125, align: 'right' }],
        i.payments.map((p) => [p.receiptNo, dateTimeFr(p.paidAt), METHOD_FR[p.method], ar(num(p.amount) - p.refunds.reduce((s, r) => s + num(r.amount), 0))]));
    }
    return { buf: await pg.finish(), patientId: i.patientId, name: `facture_${i.invoiceNo}.pdf` };
  }

  private async receipt(id: string, f: Parameters<typeof this.prescription>[1]) {
    const p = await this.prisma.payment.findUnique({ where: { id }, include: { invoice: { include: { patient: true } }, receivedByUser: { include: { staff: true } }, refunds: true } });
    if (!p) throw new NotFoundException('Paiement introuvable');
    if (!['succeeded', 'refunded'].includes(p.status)) throw new ConflictException('Ce paiement n\'a pas été encaissé');
    const inv = p.invoice;
    const pg = new Page(f, 'REÇU DE PAIEMENT', `N° ${p.receiptNo} du ${dateTimeFr(p.paidAt)}`);
    if (inv.patient) pg.patient(inv.patient);
    const refunded = p.refunds.reduce((s, r) => s + num(r.amount), 0);
    pg.table([{ header: 'Facture', width: 120 }, { header: 'Moyen de paiement', width: 140 }, { header: 'Référence', width: 135 }, { header: 'Montant', width: 100, align: 'right' }],
      [[inv.invoiceNo, `${METHOD_FR[p.method]}${p.payerPhone ? ` (${p.payerPhone})` : ''}`, p.providerRef ?? '', ar(p.amount)]]);
    pg.totals([
      ['Montant reçu', ar(p.amount), true], ...(refunded ? [['Remboursé', `- ${ar(refunded)}`] as [string, string]] : []),
      ['Reste à payer sur la facture', ar(num(inv.patientShare) - num(inv.amountPaid))],
    ]);
    const payload = p.providerPayload as { tendered?: number; change?: number } | null;
    if (payload?.tendered) pg.text(`Somme remise : ${ar(payload.tendered)}  -  monnaie rendue : ${ar(payload.change)}`, { size: 9 });
    pg.signature(p.receivedByUser?.staff ? `${p.receivedByUser.staff.lastName} ${p.receivedByUser.staff.firstName}` : p.receivedByUser?.email ?? '', 'Caisse');
    return { buf: await pg.finish(), patientId: inv.patientId, name: `recu_${p.receiptNo}.pdf` };
  }

  private async purchaseOrder(id: string, f: Parameters<typeof this.prescription>[1]) {
    const po = await this.prisma.purchaseOrder.findUnique({
      where: { id },
      include: { supplier: true, purchaseOrderLines: { include: { drug: true }, orderBy: { drug: { name: 'asc' } } }, createdByUser: { include: { staff: true } }, approvedByUser: { include: { staff: true } } },
    });
    if (!po) throw new NotFoundException('Commande introuvable');
    if (po.status === 'cancelled') throw new ConflictException('Cette commande est annulée');
    const draft = po.status === 'draft';
    const pg = new Page(f, draft ? 'BON DE COMMANDE (BROUILLON)' : 'BON DE COMMANDE', `N° ${po.orderNo}${po.orderedAt ? ` du ${dateFr(po.orderedAt)}` : ''}`);
    const s = po.supplier;
    pg.box([
      ['Fournisseur', s.name], ...(s.contact ? [['Contact', s.contact] as [string, string]] : []),
      ['Téléphone / e-mail', [s.phone, s.email].filter(Boolean).join('  -  ') || '-'], ...(s.nif || s.stat ? [['NIF / STAT', [s.nif, s.stat].filter(Boolean).join('  /  ')] as [string, string]] : []),
      ['Livraison souhaitée', po.expectedAt ? dateFr(po.expectedAt) : 'dès que possible'], ...(po.supplierReference ? [['Votre référence', po.supplierReference] as [string, string]] : []),
    ]);
    const rows = po.purchaseOrderLines.map((l, i) => [String(i + 1), `${l.drug.name} (${l.drug.code})`, `${l.qtyOrdered} ${l.drug.dispensingUnit}`, ar(l.unitCost), ar(num(l.unitCost) * l.qtyOrdered)]);
    pg.table([{ header: 'N°', width: 30 }, { header: 'Désignation', width: 215 }, { header: 'Quantité', width: 85, align: 'right' }, { header: 'Prix unitaire', width: 80, align: 'right' }, { header: 'Montant', width: 85, align: 'right' }], rows);
    pg.totals([['Total de la commande', ar(po.totalAmount), true]]);
    pg.text('Merci de rappeler le numéro de commande sur le bon de livraison et sur la facture. Les produits doivent avoir au moins 12 mois de validité à la livraison, sauf accord préalable.', { size: 9 });
    if (po.notes) pg.label('Remarques').text(po.notes);
    const signer = po.approvedByUser ?? po.createdByUser;
    pg.signature(signer?.staff ? `${signer.staff.lastName} ${signer.staff.firstName}` : signer?.email ?? '', po.approvedByUser ? 'Validé par le responsable financier' : 'Service pharmacie');
    return { buf: await pg.finish(), patientId: null, name: `bon_de_commande_${po.orderNo}.pdf` };
  }
}
