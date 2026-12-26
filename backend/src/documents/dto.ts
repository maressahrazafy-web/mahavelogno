import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const empty = ({ value }: { value: unknown }) => (value === '' ? undefined : value);

export const CATEGORIES = ['prescription', 'certificate', 'lab_report', 'imaging_image', 'imaging_report', 'discharge_letter', 'consent_form', 'id_document', 'insurance_card', 'invoice', 'receipt', 'scan', 'signature', 'photo', 'other'] as const;
export const OWNER_TYPES = ['consultation', 'prescription', 'lab_request', 'imaging_request', 'stay', 'invoice', 'patient_consent'] as const;
export const PRINT_KINDS = ['prescription', 'certificate', 'lab-results', 'imaging-report', 'discharge-letter', 'invoice', 'receipt', 'purchase-order'] as const;
export type PrintKind = (typeof PRINT_KINDS)[number];

/** Champs du formulaire d'envoi (multipart/form-data), en plus du fichier « file ». */
export class UploadDocumentDto {
  @ApiProperty({ enum: CATEGORIES, example: 'scan' })
  @IsIn(CATEGORIES, { message: 'Catégorie de document inconnue' })
  category: (typeof CATEGORIES)[number];

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-patient', description: 'Patient (le document rejoint son dossier)' })
  @IsOptional() @Transform(empty) @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId?: string;

  @ApiPropertyOptional({ enum: OWNER_TYPES, description: 'Élément auquel le document est rattaché' })
  @IsOptional() @Transform(empty) @IsIn(OWNER_TYPES)
  ownerType?: (typeof OWNER_TYPES)[number];

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-de-l-element' })
  @IsOptional() @Transform(empty) @IsUUID('all', { message: 'Identifiant invalide' })
  ownerId?: string;
}

export class DocumentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;
  @ApiPropertyOptional({ enum: OWNER_TYPES }) @IsOptional() @IsIn(OWNER_TYPES) ownerType?: (typeof OWNER_TYPES)[number];
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') ownerId?: string;
  @ApiPropertyOptional({ enum: CATEGORIES }) @IsOptional() @IsIn(CATEGORIES) category?: (typeof CATEGORIES)[number];
}

export class DeleteDocumentDto {
  @ApiProperty({ example: 'Document déposé sur le mauvais patient' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class PrintQueryDto {
  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'true : garder aussi une copie dans le dossier (documents)' })
  @IsOptional() @IsIn(['true', 'false'])
  archive?: 'true' | 'false';
}
