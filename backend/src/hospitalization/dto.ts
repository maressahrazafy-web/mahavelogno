import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min, MinLength,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const bool = ({ value }: { value: unknown }) => value === true || value === 'true';

export const ADMISSION_TYPES = ['scheduled', 'emergency', 'transfer_in', 'maternity'] as const;
export const DISCHARGE_TYPES = ['home', 'transfer_out', 'against_medical_advice', 'deceased', 'escaped'] as const;
export const BED_STATUSES = ['available', 'cleaning', 'maintenance', 'out_of_service'] as const;
export const NOTE_TYPES = ['observation', 'handover', 'incident', 'alert'] as const;
export const NOT_GIVEN = ['refused', 'missed', 'held', 'not_available'] as const;
export const ROUTES = ['oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'vaginal', 'ophthalmic', 'otic', 'nasal', 'sublingual', 'other'] as const;

// ---------------------------------------------------------------------
// Séjours et lits
// ---------------------------------------------------------------------
export class RequestStayDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiProperty({ example: 'Paludisme grave : vomissements, impossible de traiter par voie orale' })
  @Transform(trim) @IsString() @MinLength(10, { message: 'Précisez le motif d\'hospitalisation (10 caractères minimum)' }) @MaxLength(2000)
  reason: string;

  @ApiPropertyOptional({ enum: ADMISSION_TYPES, default: 'scheduled' })
  @IsOptional() @IsIn(ADMISSION_TYPES)
  admissionType?: (typeof ADMISSION_TYPES)[number];

  @ApiPropertyOptional({ example: 'HOSP', description: 'Service d\'hospitalisation (HOSP, PED…). Par défaut : HOSP' })
  @IsOptional() @Transform(upper) @IsString() @MaxLength(20)
  departmentCode?: string;

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-de-la-consultation', description: 'Consultation à l\'origine de la demande' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de consultation invalide' })
  consultationId?: string;

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-medecin', description: 'Médecin responsable (par défaut : le demandeur)' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de médecin invalide' })
  attendingDoctorId?: string;

  @ApiPropertyOptional({ example: '2026-12-23T08:00:00+03:00', description: 'Admission programmée' })
  @IsOptional() @IsDateString({}, { message: 'Date et heure invalides' })
  plannedAdmissionAt?: string;
}

export class AdmitDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-lit', description: 'Lit libre (GET /hospital/beds)' })
  @IsUUID('all', { message: 'Identifiant de lit invalide' })
  bedId: string;
}

export class BedTransferDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-lit' })
  @IsUUID('all', { message: 'Identifiant de lit invalide' })
  bedId: string;

  @ApiProperty({ example: 'Demande de chambre individuelle par la famille' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif du transfert (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class DischargeDto {
  @ApiProperty({ enum: DISCHARGE_TYPES, example: 'home' })
  @IsIn(DISCHARGE_TYPES)
  dischargeType: (typeof DISCHARGE_TYPES)[number];

  @ApiProperty({
    example: 'Paludisme grave traité par artésunate IV pendant 3 jours puis relais oral. Apyrexie depuis 48 h, alimentation reprise. Traitement de sortie : artéméther-luméfantrine 3 jours. Contrôle dans 7 jours.',
    description: 'Lettre de sortie : évolution, traitement de sortie, suivi',
  })
  @Transform(trim) @IsString() @MinLength(20, { message: 'La lettre de sortie doit faire au moins 20 caractères' }) @MaxLength(10000)
  summary: string;
}

export class CancelStayDto {
  @ApiProperty({ example: 'Patient transféré au CHU' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class BedStatusDto {
  @ApiProperty({ enum: BED_STATUSES, example: 'available', description: 'Lit nettoyé : available ; en réparation : maintenance' })
  @IsIn(BED_STATUSES)
  status: (typeof BED_STATUSES)[number];
}

export class StaysQueryDto {
  @ApiPropertyOptional({ enum: ['requested', 'admitted', 'discharged', 'cancelled'], description: 'Par défaut : demandes et patients hospitalisés' })
  @IsOptional() @IsIn(['requested', 'admitted', 'discharged', 'cancelled'])
  status?: 'requested' | 'admitted' | 'discharged' | 'cancelled';

  @ApiPropertyOptional({ example: 'HOSP' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(20) departmentCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;
  @ApiPropertyOptional({ type: Boolean, description: 'Seulement mes patients (médecin responsable)' }) @IsOptional() @Transform(bool) @IsBoolean() mine?: boolean;
}

// ---------------------------------------------------------------------
// Soins
// ---------------------------------------------------------------------
export class CarePlanItemDto {
  @ApiProperty({ example: 'Pansement du point de perfusion' })
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(255)
  description: string;

  @ApiProperty({ example: '2 fois par jour' })
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(50)
  frequency: string;

  @ApiPropertyOptional({ example: 'PANS', description: 'Acte facturable (GET /billing/acts) : PANS, INJ, PERF…' })
  @IsOptional() @Transform(upper) @IsString() @MaxLength(20)
  actCode?: string;

  @ApiPropertyOptional({ example: '2026-12-26T20:00:00+03:00' })
  @IsOptional() @IsDateString({}, { message: 'Date et heure invalides' })
  endAt?: string;
}

export class StopCareDto {
  @ApiProperty({ example: 'Perfusion retirée, relais par voie orale' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(255)
  reason: string;
}

export class NursingActDto {
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-soin-planifie', description: 'Soin du plan réalisé' })
  @IsOptional() @IsUUID('all') carePlanItemId?: string;

  @ApiPropertyOptional({ example: 'PANS', description: 'Acte facturable (sinon celui du soin planifié)' })
  @IsOptional() @Transform(upper) @IsString() @MaxLength(20) actCode?: string;

  @ApiPropertyOptional({ example: 'Pansement refait, point propre' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255) description?: string;

  @ApiPropertyOptional({ example: 'Pas de rougeur ni d\'écoulement' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(2000) notes?: string;
}

export class GiveDto {
  @ApiPropertyOptional({ example: '1 comprimé', description: 'Dose donnée (par défaut : la dose prescrite)' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(1) @MaxLength(50) doseGiven?: string;

  @ApiPropertyOptional({ example: 1, default: 1, description: 'Unités sorties du stock (comprimés, ampoules, flacons…)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) units?: number;

  @ApiPropertyOptional({ example: 'PAT-2026-000136', description: 'Bracelet du patient scanné (contrôle « bon patient »)' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(50) patientBarcode?: string;

  @ApiPropertyOptional({ example: 'PARA500', description: 'Code du médicament ou n° de lot scanné (contrôle « bon médicament »)' })
  @IsOptional() @Transform(upper) @IsString() @MaxLength(50) drugBarcode?: string;

  @ApiPropertyOptional({ example: 'Pris avec un verre d\'eau' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string;
}

export class NotGivenDto {
  @ApiProperty({ enum: NOT_GIVEN, example: 'refused', description: 'Refusé, oublié, suspendu (avis médical), non disponible' })
  @IsIn(NOT_GIVEN)
  status: (typeof NOT_GIVEN)[number];

  @ApiProperty({ example: 'Patient nauséeux, refuse le comprimé' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(1000)
  reason: string;
}

export class PrnDto extends GiveDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-de-la-ligne-si-besoin', description: 'Ligne d\'ordonnance « si besoin »' })
  @IsUUID('all', { message: 'Identifiant de ligne d\'ordonnance invalide' })
  prescriptionLineId: string;
}

export class NoteDto {
  @ApiPropertyOptional({ enum: NOTE_TYPES, default: 'observation' })
  @IsOptional() @IsIn(NOTE_TYPES)
  type?: (typeof NOTE_TYPES)[number];

  @ApiProperty({ example: 'Fièvre à 39,5 °C à 22 h malgré le paracétamol, frissons. Médecin de garde prévenu.' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(5000)
  content: string;

  @ApiPropertyOptional({ type: Boolean, default: false, description: 'Signaler au médecin responsable (automatique pour une alerte)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  notifyDoctor?: boolean;
}

export class MarQueryDto {
  @ApiPropertyOptional({ example: '2026-12-22', description: 'Jour du plan (par défaut : aujourd\'hui)' })
  @IsOptional() @IsDateString({ strict: true }) date?: string;
}

export class RoundsQueryDto {
  @ApiPropertyOptional({ example: 'HOSP' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(20) departmentCode?: string;

  @ApiPropertyOptional({ example: 2, default: 2, description: 'Prises à venir dans les N prochaines heures (plus les retards)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24) hours?: number;
}
