import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { ageAt, paginate, toIsoDate } from '../common/pagination.js';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuthUser } from '../auth/auth.types.js';
import type {
  CreateAllergyDto, CreatePatientDto, CreateVitalsDto, DuplicateCheckDto, MedicalRecordQueryDto,
  SearchPatientsDto, UpdatePatientDto,
} from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? null : Number(d));
const ACTIVE: Prisma.PatientWhereInput = { deletedAt: null, mergedIntoId: null };

export interface DuplicateCandidate {
  id: string;
  patientNo: string;
  lastName: string;
  firstName: string;
  dob: string | null;
  phone: string | null;
  score: number;
  reasons: string[];
}

@Injectable()
export class PatientsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  // ------------------------------------------------------------------
  // Recherche
  // ------------------------------------------------------------------
  async search(q: SearchPatientsDto) {
    const terms = (q.q ?? '').split(/\s+/).filter((t) => t.length > 0).slice(0, 5);
    const where: Prisma.PatientWhereInput = {
      ...ACTIVE,
      ...(q.sex ? { sex: q.sex } : {}),
      AND: terms.map((t) => {
        const digits = t.replace(/\D/g, '');
        return {
          OR: [
            { lastName: { contains: t, mode: 'insensitive' } },
            { firstName: { contains: t, mode: 'insensitive' } },
            { patientNo: { contains: t, mode: 'insensitive' } },
            ...(digits.length >= 4 ? [{ phone: { contains: digits } }, { nationalId: { startsWith: digits } }] : []),
          ],
        } satisfies Prisma.PatientWhereInput;
      }),
    };
    const [rows, total] = await Promise.all([
      this.prisma.patient.findMany({
        where,
        orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
        include: { patientInsurances: { include: { insurer: true }, take: 1 } },
      }),
      this.prisma.patient.count({ where }),
    ]);
    return paginate(
      rows.map((p) => ({
        id: p.id,
        patientNo: p.patientNo,
        lastName: p.lastName,
        firstName: p.firstName,
        dob: toIsoDate(p.dob),
        age: ageAt(p.dob),
        sex: p.sex,
        phone: p.phone,
        fokontany: p.fokontany,
        insurer: p.patientInsurances[0]?.insurer.name ?? null,
      })),
      total,
      q,
    );
  }

  // ------------------------------------------------------------------
  // Détection de doublons
  //
  // Les noms malgaches partagent souvent de longues séquences (RANDRIA…,
  // RAKOTO…, …SOA) : une simple similarité sur le nom complet confond des
  // familles différentes. On procède donc en deux temps :
  //   1. la base sélectionne largement des candidats (pg_trgm, téléphone, CIN, date) ;
  //   2. on compare NOM et PRÉNOM séparément, en tolérant fautes de frappe
  //      (RAZAFI / RAZAFY) et diminutifs (Solofo / Solofoniaina).
  // Un même téléphone ne suffit pas (une mère et son enfant le partagent souvent).
  // ------------------------------------------------------------------
  async findDuplicates(d: DuplicateCheckDto): Promise<DuplicateCandidate[]> {
    const name = `${d.lastName} ${d.firstName}`.toLowerCase();
    const rows = await this.prisma.$queryRaw<
      { id: string; patient_no: string; last_name: string; first_name: string; dob: Date; phone: string | null; national_id: string | null; score: number }[]
    >`
      SELECT id, patient_no, last_name, first_name, dob, phone, national_id,
             similarity(lower(last_name || ' ' || first_name), ${name})::float AS score
        FROM patients
       WHERE deleted_at IS NULL AND merged_into_id IS NULL
         AND (   similarity(lower(last_name || ' ' || first_name), ${name}) > 0.3
              OR (${d.phone ?? null}::text IS NOT NULL AND phone = ${d.phone ?? null})
              OR (${d.nationalId ?? null}::text IS NOT NULL AND national_id = ${d.nationalId ?? null})
              OR dob = ${d.dob ?? null}::date)
       ORDER BY score DESC
       LIMIT 50`;

    const out: DuplicateCandidate[] = [];
    for (const r of rows) {
      const sameLast = lastNamesMatch(d.lastName, r.last_name);
      const sameFirst = firstNamesMatch(d.firstName, r.first_name);
      const sameCin = !!d.nationalId && r.national_id === d.nationalId;
      const samePhone = !!d.phone && r.phone === d.phone;
      const sameDob = !!d.dob && toIsoDate(r.dob) === d.dob;
      // Homonymes : à plus de 2 ans d'écart de naissance, ce sont deux personnes différentes
      // (une tolérance de 2 ans couvre les erreurs de saisie et les dates estimées)
      const dobCompatible = !d.dob || Math.abs(new Date(`${d.dob}T00:00:00Z`).getTime() - r.dob.getTime()) <= 2 * 365.25 * 86_400_000;

      const isDuplicate =
        sameCin ||
        (sameLast && sameFirst && dobCompatible) ||
        (sameDob && (sameLast || sameFirst)) ||
        (samePhone && sameFirst);
      if (!isDuplicate) continue;

      const reasons: string[] = [];
      if (sameCin) reasons.push('Même numéro de CIN');
      if (sameLast && sameFirst) reasons.push('Nom et prénom identiques ou très proches');
      else if (sameLast) reasons.push('Nom identique ou très proche');
      else if (sameFirst) reasons.push('Prénom identique ou très proche');
      if (sameDob) reasons.push('Même date de naissance');
      if (samePhone) reasons.push('Même numéro de téléphone');

      const score = Math.min(1, (sameCin ? 0.5 : 0) + (sameLast ? 0.2 : 0) + (sameFirst ? 0.2 : 0) + (sameDob ? 0.3 : 0) + (samePhone ? 0.1 : 0));
      out.push({
        id: r.id, patientNo: r.patient_no, lastName: r.last_name, firstName: r.first_name,
        dob: toIsoDate(r.dob), phone: r.phone, score: Math.round(score * 100) / 100, reasons,
      });
    }
    return out.sort((a, b) => b.score - a.score).slice(0, 10);
  }

  // ------------------------------------------------------------------
  // Création (numéro patient + DME + contacts + consentements, en une transaction)
  // ------------------------------------------------------------------
  async create(dto: CreatePatientDto, user: AuthUser) {
    const dob = new Date(`${dto.dob}T00:00:00Z`);
    if (dob > new Date()) throw new BadRequestException('La date de naissance ne peut pas être dans le futur');
    const age = ageAt(dob);
    if (age < 18 && !dto.contacts?.some((c) => c.isLegalGuardian)) {
      throw new BadRequestException('Patient mineur : indiquez au moins un tuteur légal dans les contacts');
    }
    if (!dto.phone && !dto.phoneAlt && !dto.email && !dto.address) {
      throw new BadRequestException('Indiquez au moins un moyen de contact : téléphone, e-mail ou adresse');
    }

    // Les ressemblances n'empêchent pas la création (chaque patient a son propre identifiant) :
    // elles sont seulement renvoyées à titre d'information.
    const possibleDuplicates = await this.findDuplicates(dto);

    const facilityId = await this.userFacility(user);
    const created = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('PAT') AS no`;
      return tx.patient.create({
        data: {
          patientNo: no,
          lastName: dto.lastName,
          firstName: dto.firstName,
          dob,
          dobIsEstimated: dto.dobIsEstimated ?? false,
          sex: dto.sex,
          nationalId: dto.nationalId,
          phone: dto.phone,
          phoneAlt: dto.phoneAlt,
          email: dto.email,
          address: dto.address,
          fokontany: dto.fokontany,
          city: dto.city,
          region: dto.region,
          occupation: dto.occupation,
          maritalStatus: dto.maritalStatus,
          preferredLanguage: dto.preferredLanguage ?? 'fr',
          registeredFacilityId: facilityId,
          createdBy: user.id,
          patientContacts: {
            create: (dto.contacts ?? []).map((c) => ({
              fullName: c.fullName, relationship: c.relationship, phone: c.phone, isLegalGuardian: c.isLegalGuardian ?? false,
            })),
          },
          patientConsents: {
            create: [
              { consentType: 'data_processing', granted: dto.consentDataProcessing, method: 'paper', collectedBy: user.id },
              { consentType: 'sms_contact', granted: dto.consentSms ?? true, method: 'paper', collectedBy: user.id },
            ],
          },
        },
      });
    });
    return { ...(await this.findOne(created.id)), possibleDuplicates };
  }

  // ------------------------------------------------------------------
  // Fiche administrative (sans données médicales)
  // ------------------------------------------------------------------
  async findOne(id: string) {
    const p = await this.prisma.patient.findFirst({
      where: { id, deletedAt: null },
      include: {
        patientContacts: true,
        patientInsurances: { include: { insurer: true }, orderBy: { validFrom: 'desc' } },
        medicalRecord: { select: { bloodGroup: true } },
        mergedInto: { select: { id: true, patientNo: true } },
        patientConsents: { orderBy: { collectedAt: 'desc' } },
      },
    });
    if (!p) throw new NotFoundException('Patient introuvable');

    const latestConsent = (type: string) => p.patientConsents.find((c) => c.consentType === type);
    return {
      id: p.id,
      patientNo: p.patientNo,
      lastName: p.lastName,
      firstName: p.firstName,
      birthName: p.birthName,
      dob: toIsoDate(p.dob),
      dobIsEstimated: p.dobIsEstimated,
      age: ageAt(p.dob),
      sex: p.sex,
      nationalId: p.nationalId,
      phone: p.phone,
      phoneAlt: p.phoneAlt,
      email: p.email,
      address: p.address,
      fokontany: p.fokontany,
      city: p.city,
      region: p.region,
      occupation: p.occupation,
      maritalStatus: p.maritalStatus,
      preferredLanguage: p.preferredLanguage,
      bloodGroup: p.medicalRecord?.bloodGroup ?? 'unknown',
      isDeceased: p.isDeceased,
      mergedInto: p.mergedInto,
      createdAt: p.createdAt,
      contacts: p.patientContacts.map((c) => ({
        id: c.id, fullName: c.fullName, relationship: c.relationship, phone: c.phone,
        isLegalGuardian: c.isLegalGuardian, isEmergency: c.isEmergency,
      })),
      insurances: p.patientInsurances.map((i) => ({
        id: i.id, insurer: i.insurer.name, insurerType: i.insurer.insurerType, policyNo: i.policyNo,
        coveragePct: num(i.coveragePct), validFrom: toIsoDate(i.validFrom), validTo: toIsoDate(i.validTo),
        isActive: !i.validTo || i.validTo >= new Date(),
      })),
      consents: {
        dataProcessing: latestConsent('data_processing')?.granted ?? null,
        sms: latestConsent('sms_contact')?.granted ?? null,
      },
    };
  }

  // ------------------------------------------------------------------
  // Modification de l'identité
  // ------------------------------------------------------------------
  async update(id: string, dto: UpdatePatientDto) {
    await this.ensureExists(id);
    const data: Prisma.PatientUpdateInput = { ...dto, dob: dto.dob ? new Date(`${dto.dob}T00:00:00Z`) : undefined };
    await this.prisma.withAudit((tx) => tx.patient.update({ where: { id }, data }));
    return this.findOne(id);
  }

  // ------------------------------------------------------------------
  // Dossier médical (DME) : lecture tracée avec sa finalité
  // ------------------------------------------------------------------
  async medicalRecord(id: string, q: MedicalRecordQueryDto, purpose: string | undefined) {
    const patient = await this.findOne(id);
    const take = q.limit;
    const [allergies, history, vitals, consultations, prescriptions, labResults, currentStay, imagingReports] = await Promise.all([
      this.prisma.allergy.findMany({ where: { patientId: id, isActive: true }, orderBy: { recordedAt: 'desc' } }),
      this.prisma.medicalHistory.findMany({
        where: { patientId: id, isActive: true }, include: { icd10: true },
        orderBy: [{ isChronic: 'desc' }, { recordedAt: 'desc' }],
      }),
      this.prisma.vital.findMany({ where: { patientId: id }, orderBy: { measuredAt: 'desc' }, take }),
      this.prisma.consultation.findMany({
        where: { patientId: id, status: { not: 'cancelled' } }, orderBy: { startedAt: 'desc' }, take,
        include: { staff: true, diagnoses: { include: { icd10: true }, orderBy: { isPrimary: 'desc' } } },
      }),
      this.prisma.prescription.findMany({
        where: { patientId: id, status: { in: ['active', 'partially_dispensed'] } }, orderBy: { issuedAt: 'desc' },
        include: { prescriber: true, prescriptionLines: { include: { drug: true }, orderBy: { position: 'asc' } } },
      }),
      this.prisma.labResult.findMany({
        where: { patientId: id, status: 'validated' }, orderBy: { validatedAt: 'desc' }, take: take * 3,
        include: { test: true },
      }),
      this.prisma.stay.findFirst({
        where: { patientId: id, status: 'admitted' },
        include: { bedAssignments: { where: { endAt: null }, include: { bed: { include: { room: true } } } } },
      }),
      this.prisma.imagingReport.findMany({
        where: { patientId: id, isFinal: true }, orderBy: { finalizedAt: 'desc' }, take,
        include: { request: { include: { exam: true } }, reportedByStaff: true },
      }),
    ]);

    await this.audit.log({ action: 'read', entity: 'medical_records', entityId: id, patientId: id, purpose: purpose ?? 'Non précisée' });

    const dr = (s: { title: string | null; lastName: string; firstName: string }) => `${s.title ?? ''} ${s.lastName} ${s.firstName}`.trim();
    return {
      patient: {
        id: patient.id, patientNo: patient.patientNo, lastName: patient.lastName, firstName: patient.firstName,
        age: patient.age, sex: patient.sex, bloodGroup: patient.bloodGroup,
      },
      allergies: allergies.map((a) => ({
        id: a.id, type: a.allergenType, substance: a.substance, reaction: a.reaction, severity: a.severity, recordedAt: a.recordedAt,
      })),
      history: history.map((h) => ({
        id: h.id, type: h.historyType, icd10Code: h.icd10Code, label: h.label, isChronic: h.isChronic, onsetDate: toIsoDate(h.onsetDate),
      })),
      vitals: vitals.map((v) => this.mapVital(v)),
      consultations: consultations.map((c) => ({
        id: c.id, date: c.startedAt, type: c.consultationType, status: c.status, doctor: dr(c.staff), reason: c.reason,
        conclusion: c.conclusion,
        diagnoses: c.diagnoses.map((d) => ({ code: d.icd10Code, label: d.icd10.label, isPrimary: d.isPrimary })),
      })),
      activePrescriptions: prescriptions.map((p) => ({
        id: p.id, prescriptionNo: p.prescriptionNo, issuedAt: p.issuedAt, prescriber: dr(p.prescriber), status: p.status,
        lines: p.prescriptionLines.map((l) => ({
          drug: l.drug.name, dci: l.drug.dci, dose: l.dose, frequency: l.frequency, durationDays: l.durationDays,
          quantity: num(l.quantity), quantityDispensed: num(l.quantityDispensed), instructions: l.instructions,
        })),
      })),
      labResults: labResults.map((r) => ({
        id: r.id, test: r.test.name, value: r.valueNumeric != null ? num(r.valueNumeric) : r.valueText, unit: r.unit,
        refLow: num(r.refLow), refHigh: num(r.refHigh), refText: r.refText, flag: r.flag, validatedAt: r.validatedAt,
      })),
      imagingReports: imagingReports.map((r) => ({
        id: r.id, requestId: r.requestId, exam: r.request.exam.name, date: r.request.performedAt ?? r.reportedAt,
        conclusion: r.conclusion, radiologist: dr(r.reportedByStaff), finalizedAt: r.finalizedAt,
      })),
      currentStay: currentStay && {
        id: currentStay.id, stayNo: currentStay.stayNo, admittedAt: currentStay.admittedAt, reason: currentStay.reason,
        bed: currentStay.bedAssignments[0] ? `${currentStay.bedAssignments[0].bed.label}` : null,
      },
    };
  }

  // ------------------------------------------------------------------
  // Paramètres vitaux
  // ------------------------------------------------------------------
  async listVitals(id: string, page: number, pageSize: number) {
    await this.ensureExists(id);
    const where = { patientId: id };
    const [rows, total] = await Promise.all([
      this.prisma.vital.findMany({ where, orderBy: { measuredAt: 'desc' }, skip: (page - 1) * pageSize, take: pageSize }),
      this.prisma.vital.count({ where }),
    ]);
    return paginate(rows.map((v) => this.mapVital(v)), total, { page, pageSize });
  }

  async addVitals(id: string, dto: CreateVitalsDto, user: AuthUser, consultationId?: string) {
    await this.ensureExists(id);
    if (dto.systolicBp != null && dto.diastolicBp != null && dto.systolicBp <= dto.diastolicBp) {
      throw new BadRequestException('La tension systolique doit être supérieure à la diastolique');
    }
    const values = [dto.systolicBp, dto.heartRate, dto.temperatureC, dto.spo2, dto.weightKg, dto.heightCm, dto.glycemiaGL, dto.respRate, dto.painScore];
    if (values.every((v) => v == null)) throw new BadRequestException('Saisissez au moins une mesure');

    // IMC calculé par le serveur (la base vérifie sa cohérence)
    const bmi = dto.weightKg && dto.heightCm ? Math.round((dto.weightKg / (dto.heightCm / 100) ** 2) * 100) / 100 : undefined;
    const stay = await this.prisma.stay.findFirst({ where: { patientId: id, status: 'admitted' }, select: { id: true } });

    const v = await this.prisma.withAudit((tx) =>
      tx.vital.create({
        data: {
          patientId: id,
          consultationId,
          stayId: stay?.id,
          measuredBy: user.staffId,
          systolicBp: dto.systolicBp, diastolicBp: dto.diastolicBp, heartRate: dto.heartRate, respRate: dto.respRate,
          temperatureC: dto.temperatureC, spo2: dto.spo2, weightKg: dto.weightKg, heightCm: dto.heightCm, bmi,
          glycemiaGL: dto.glycemiaGL, painScore: dto.painScore, notes: dto.notes,
        },
      }),
    );
    return this.mapVital(v);
  }

  // ------------------------------------------------------------------
  // Allergies
  // ------------------------------------------------------------------
  async addAllergy(id: string, dto: CreateAllergyDto, user: AuthUser) {
    await this.ensureExists(id);
    const exists = await this.prisma.allergy.findFirst({
      where: { patientId: id, isActive: true, substance: { equals: dto.substance, mode: 'insensitive' } },
    });
    if (exists) throw new ConflictException(`Allergie « ${dto.substance} » déjà enregistrée pour ce patient`);
    return this.prisma.withAudit((tx) =>
      tx.allergy.create({
        data: { patientId: id, allergenType: dto.allergenType, substance: dto.substance, reaction: dto.reaction, severity: dto.severity, recordedBy: user.id },
      }),
    );
  }

  // ------------------------------------------------------------------
  private async ensureExists(id: string) {
    const p = await this.prisma.patient.findFirst({ where: { id, deletedAt: null }, select: { id: true } });
    if (!p) throw new NotFoundException('Patient introuvable');
  }

  private async userFacility(user: AuthUser): Promise<string | null> {
    if (user.staffId) {
      const s = await this.prisma.staff.findUnique({ where: { id: user.staffId }, select: { facilityId: true } });
      if (s) return s.facilityId;
    }
    return (await this.prisma.facility.findFirst({ where: { isActive: true }, select: { id: true } }))?.id ?? null;
  }

  private mapVital(v: Prisma.VitalGetPayload<object>) {
    return {
      id: v.id, measuredAt: v.measuredAt, systolicBp: v.systolicBp, diastolicBp: v.diastolicBp, heartRate: v.heartRate,
      respRate: v.respRate, temperatureC: num(v.temperatureC), spo2: v.spo2, weightKg: num(v.weightKg), heightCm: num(v.heightCm),
      bmi: num(v.bmi), glycemiaGL: num(v.glycemiaGL), painScore: v.painScore, notes: v.notes,
      consultationId: v.consultationId, stayId: v.stayId,
    };
  }
}

// ----------------------------------------------------------------------
// Comparaison de noms (sans accents ni casse)
// ----------------------------------------------------------------------
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z ]/g, ' ').trim();

/** Distance d'édition (nombre de lettres à changer, ajouter ou retirer). */
function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Noms de famille : identiques, ou 1 faute (2 pour un nom long). */
export function lastNamesMatch(a: string, b: string): boolean {
  const x = normalize(a).replace(/ /g, '');
  const y = normalize(b).replace(/ /g, '');
  const tolerance = Math.min(x.length, y.length) >= 9 ? 2 : 1;
  return levenshtein(x, y) <= tolerance;
}

/** Prénoms : un prénom en commun, à 1 faute près, ou diminutif (Solofo / Solofoniaina). */
export function firstNamesMatch(a: string, b: string): boolean {
  const xs = normalize(a).split(/\s+/).filter(Boolean);
  const ys = normalize(b).split(/\s+/).filter(Boolean);
  return xs.some((x) =>
    ys.some((y) => levenshtein(x, y) <= (Math.min(x.length, y.length) >= 5 ? 1 : 0)
      || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x)))),
  );
}
