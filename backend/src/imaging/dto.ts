import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const bool = ({ value }: { value: unknown }) => value === true || value === 'true';

export const IMAGING_STATUSES = ['requested', 'scheduled', 'performed', 'reported', 'cancelled'] as const;
export const MODALITIES = ['xray', 'ultrasound', 'ct', 'mri', 'mammography', 'ecg', 'endoscopy', 'other'] as const;

export class ScheduleImagingDto {
  @ApiProperty({ example: '2026-12-23', description: 'Date de l\'examen (heure de Madagascar)' })
  @IsDateString({ strict: true }, { message: 'Date invalide (format AAAA-MM-JJ)' })
  date: string;

  @ApiProperty({ example: '09:30' })
  @Matches(/^([01]\d|2[0-3]):[0-5]\d$/, { message: 'Heure invalide (format HH:MM)' })
  time: string;

  @ApiPropertyOptional({ type: Boolean, default: true, description: 'Envoyer au patient un SMS avec la date et les consignes' })
  @IsOptional() @Transform(bool) @IsBoolean()
  sendSms?: boolean;
}

export class PerformImagingDto {
  @ApiPropertyOptional({ example: '2026-12-22T10:15:00+03:00', description: 'Heure de réalisation (par défaut : maintenant)' })
  @IsOptional() @IsDateString({}, { message: 'Date et heure invalides' })
  performedAt?: string;
}

export class ImagingReportDto {
  @ApiPropertyOptional({ example: 'Cliché thoracique de face, en inspiration, debout.' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(3000)
  technique?: string;

  @ApiProperty({ example: 'Opacité alvéolaire du lobe inférieur droit avec bronchogramme aérique. Pas d\'épanchement pleural. Silhouette cardiaque normale.' })
  @Transform(trim) @IsString() @MinLength(10, { message: 'Décrivez les résultats (10 caractères minimum)' }) @MaxLength(10000)
  findings: string;

  @ApiProperty({ example: 'Pneumopathie franche lobaire inférieure droite.' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'La conclusion est obligatoire' }) @MaxLength(3000)
  conclusion: string;

  @ApiPropertyOptional({ type: Boolean, default: false, description: 'true : compte rendu définitif (signé), il ne pourra plus être modifié' })
  @IsOptional() @Transform(bool) @IsBoolean()
  final?: boolean;

  @ApiPropertyOptional({ example: '1.2.840.113619.2.55.3.604688119.971.1702380000.1', description: 'Identifiant DICOM de l\'étude (futur PACS)' })
  @IsOptional() @IsString() @MaxLength(128)
  dicomStudyUid?: string;
}

export class CancelImagingDto {
  @ApiProperty({ example: 'Patient transféré au CHU avant l\'examen' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class ImagingQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: IMAGING_STATUSES })
  @IsOptional() @IsIn(IMAGING_STATUSES)
  status?: (typeof IMAGING_STATUSES)[number];

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement les examens non terminés (par défaut si aucun statut)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  pending?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement mes demandes (médecin prescripteur)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional({ enum: MODALITIES })
  @IsOptional() @IsIn(MODALITIES)
  modality?: (typeof MODALITIES)[number];

  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;

  @ApiPropertyOptional({ example: '2026-12-23', description: 'Examens planifiés ce jour-là' })
  @IsOptional() @IsDateString({ strict: true }) scheduledOn?: string;
}
