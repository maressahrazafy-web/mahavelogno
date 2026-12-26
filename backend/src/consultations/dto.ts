import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, MinLength,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);

export const CONSULTATION_TYPES = ['first_visit', 'follow_up', 'emergency', 'chronic_follow_up', 'teleconsultation'] as const;
export const CERTAINTIES = ['suspected', 'probable', 'confirmed', 'ruled_out'] as const;
export const CERTIFICATE_TYPES = ['medical', 'sick_leave', 'fitness', 'school', 'sport', 'other'] as const;
export const ORDER_PRIORITIES = ['routine', 'urgent', 'stat'] as const;

export class OpenConsultationDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiPropertyOptional({ description: 'Ticket de file d\'attente (le RDV lié est repris automatiquement)' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de ticket invalide' })
  queueTicketId?: string;

  @ApiPropertyOptional({ enum: CONSULTATION_TYPES, default: 'first_visit' })
  @IsOptional() @IsIn(CONSULTATION_TYPES)
  consultationType?: (typeof CONSULTATION_TYPES)[number];

  @ApiPropertyOptional({ example: 'Fièvre et maux de tête depuis 2 jours', description: 'Motif (par défaut : celui du ticket ou du RDV)' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(2000)
  reason?: string;
}

export class UpdateConsultationDto {
  @ApiPropertyOptional({ example: 'Fièvre et maux de tête depuis 2 jours' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(2000)
  reason?: string;

  @ApiPropertyOptional({ example: 'Début brutal il y a 48 h, frissons, pas de toux. Retour de Mahajanga il y a 10 jours.', description: 'Anamnèse : histoire de la maladie' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(5000)
  historyOfIllness?: string;

  @ApiPropertyOptional({ example: 'T° 39,2 °C. Conscient, pas de raideur de nuque. Abdomen souple, rate non palpable.', description: 'Examen clinique' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(5000)
  clinicalExam?: string;

  @ApiPropertyOptional({ example: { glasgow: 15, hepatomegalie: false }, description: 'Champs propres à la spécialité (libres)' })
  @IsOptional() @IsObject()
  structuredExam?: Record<string, unknown>;

  @ApiPropertyOptional({ example: 'TDR paludisme demandé' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(5000)
  observations?: string;

  @ApiPropertyOptional({ example: 'Paludisme simple. Traitement ambulatoire, contrôle si persistance de la fièvre.' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(5000)
  conclusion?: string;

  @ApiPropertyOptional({ example: '2027-01-05', description: 'Date de contrôle conseillée' })
  @IsOptional() @IsDateString({ strict: true })
  followUpDate?: string;
}

export class CloseConsultationDto extends UpdateConsultationDto {}

export class AddDiagnosisDto {
  @ApiProperty({ example: 'B50.9', description: 'Code CIM-10 (GET /icd10?q=…)' })
  @Transform(upper) @Matches(/^[A-Z]\d{2}(\.\d{1,2})?$/, { message: 'Code CIM-10 invalide (ex. B50.9)' })
  icd10Code: string;

  @ApiPropertyOptional({ default: false, example: true, description: 'Diagnostic principal (un seul par consultation)' })
  @IsOptional() @IsBoolean()
  isPrimary?: boolean;

  @ApiPropertyOptional({ enum: CERTAINTIES, default: 'confirmed' })
  @IsOptional() @IsIn(CERTAINTIES)
  certainty?: (typeof CERTAINTIES)[number];

  @ApiPropertyOptional({ example: 'Confirmé par TDR', description: 'Précision libre' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  label?: string;
}

export class AddendumDto {
  @ApiProperty({ example: 'Résultat du TDR : positif. Traitement confirmé.' })
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(5000)
  content: string;
}

export class CancelConsultationDto {
  @ApiProperty({ example: 'Ouverte par erreur sur le mauvais patient' })
  @Transform(trim) @IsString() @MinLength(5) @MaxLength(255)
  reason: string;
}

export class CreateCertificateDto {
  @ApiProperty({ enum: CERTIFICATE_TYPES, example: 'sick_leave', description: 'medical, sick_leave (arrêt de travail), fitness (aptitude), school, sport, other' })
  @IsIn(CERTIFICATE_TYPES)
  certificateType: (typeof CERTIFICATE_TYPES)[number];

  @ApiPropertyOptional({ example: 3, description: 'Jours de repos (arrêt de travail)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90)
  restDays?: number;

  @ApiPropertyOptional({ example: '2026-12-22', description: 'Début (par défaut : aujourd\'hui)' })
  @IsOptional() @IsDateString({ strict: true })
  validFrom?: string;

  @ApiPropertyOptional({ description: 'Texte personnalisé (sinon, texte type selon le certificat)' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(20) @MaxLength(3000)
  content?: string;
}

export class CreateLabRequestDto {
  @ApiProperty({ example: ['TDR', 'NFS'], description: 'Codes des analyses (GET /lab-tests)' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @IsString({ each: true })
  testCodes: string[];

  @ApiPropertyOptional({ enum: ORDER_PRIORITIES, default: 'routine', description: 'routine, urgent, stat (immédiat)' })
  @IsOptional() @IsIn(ORDER_PRIORITIES)
  priority?: (typeof ORDER_PRIORITIES)[number];

  @ApiPropertyOptional({ example: 'Fièvre au retour de zone d\'endémie palustre', description: 'Renseignements cliniques pour le laboratoire' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  clinicalInfo?: string;
}

export class CreateImagingRequestDto {
  @ApiProperty({ example: 'RX-THX', description: 'Code de l\'examen (GET /imaging-exams)' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(30)
  examCode: string;

  @ApiPropertyOptional({ enum: ORDER_PRIORITIES, default: 'routine' })
  @IsOptional() @IsIn(ORDER_PRIORITIES)
  priority?: (typeof ORDER_PRIORITIES)[number];

  @ApiPropertyOptional({ example: 'Toux fébrile, crépitants base droite : pneumopathie ?' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  clinicalInfo?: string;
}

export class ConsultationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') staffId?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement mes consultations (médecin connecté)' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ enum: ['open', 'closed', 'cancelled'] })
  @IsOptional() @IsIn(['open', 'closed', 'cancelled'])
  status?: 'open' | 'closed' | 'cancelled';

  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) to?: string;
}
