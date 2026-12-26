import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsOptional, IsString, IsUUID, MaxLength, MinLength,
  ValidateNested, Validate, ValidatorConstraint, type ValidatorConstraintInterface,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const bool = ({ value }: { value: unknown }) => value === true || value === 'true';

export const SPECIMEN_TYPES = ['blood', 'serum', 'plasma', 'urine', 'stool', 'csf', 'swab', 'sputum', 'tissue', 'other'] as const;
export const LAB_STATUSES = ['requested', 'sample_collected', 'in_progress', 'partially_validated', 'validated', 'cancelled'] as const;
export const LAB_STAGES = ['to_collect', 'to_receive', 'to_enter', 'to_validate'] as const;

/** Valeur d'un résultat : un nombre (12.5) ou un texte (« Positif »). */
@ValidatorConstraint({ name: 'resultValue' })
class ResultValueConstraint implements ValidatorConstraintInterface {
  validate(v: unknown) {
    return (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.trim().length > 0 && v.length <= 2000);
  }
  defaultMessage() {
    return 'La valeur doit être un nombre (ex. 12.5) ou un texte (ex. « Positif »)';
  }
}

export class CollectSamplesDto {
  @ApiPropertyOptional({
    enum: SPECIMEN_TYPES, isArray: true, example: ['blood'],
    description: 'Types de prélèvement à enregistrer. Par défaut : tous ceux dont la demande a encore besoin',
  })
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsIn(SPECIMEN_TYPES, { each: true })
  specimenTypes?: (typeof SPECIMEN_TYPES)[number][];
}

export class RejectSampleDto {
  @ApiProperty({ example: 'Échantillon hémolysé, à reprélever' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif du rejet (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class ResultEntryDto {
  @ApiProperty({ example: 'NFS-HB', description: 'Code de l\'analyse, ou du composant pour un bilan (NFS-HB, NFS-GB…)' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(30)
  testCode: string;

  @ApiProperty({ oneOf: [{ type: 'number' }, { type: 'string' }], example: 11.2, description: 'Nombre (virgule acceptée : « 11,2 ») ou texte (« Positif »)' })
  @Validate(ResultValueConstraint)
  value: number | string;

  @ApiPropertyOptional({ example: 'Contrôlé sur un second passage' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional({ type: Boolean, description: 'Résultat texte seulement : le marquer anormal' })
  @IsOptional() @Transform(bool) @IsBoolean()
  abnormal?: boolean;
}

export class EnterResultsDto {
  @ApiProperty({ type: [ResultEntryDto] })
  @IsArray() @ArrayMinSize(1, { message: 'Saisissez au moins un résultat' }) @ArrayMaxSize(50)
  @ValidateNested({ each: true }) @Type(() => ResultEntryDto)
  results: ResultEntryDto[];
}

export class ValidateResultsDto {
  @ApiPropertyOptional({
    type: [String], example: [],
    description: 'Résultats à valider. Vide ou absent : tous les résultats saisis de la demande',
  })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsUUID('all', { each: true, message: 'Identifiant de résultat invalide' })
  resultIds?: string[];
}

export class CorrectResultDto {
  @ApiProperty({ oneOf: [{ type: 'number' }, { type: 'string' }], example: 12.4 })
  @Validate(ResultValueConstraint)
  value: number | string;

  @ApiProperty({ example: 'Erreur de transcription : 12,4 et non 1,24' })
  @Transform(trim) @IsString() @MinLength(10, { message: 'Expliquez la correction (10 caractères minimum)' }) @MaxLength(1000)
  reason: string;
}

export class CancelLabRequestDto {
  @ApiProperty({ example: 'Analyse déjà faite en ville la veille' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class LabRequestsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: LAB_STAGES, description: 'Liste de travail : à prélever, à réceptionner, à saisir, à valider' })
  @IsOptional() @IsIn(LAB_STAGES)
  stage?: (typeof LAB_STAGES)[number];

  @ApiPropertyOptional({ enum: LAB_STATUSES })
  @IsOptional() @IsIn(LAB_STATUSES)
  status?: (typeof LAB_STATUSES)[number];

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement les demandes non terminées (par défaut si aucun statut)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  pending?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement mes demandes (médecin prescripteur)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  mine?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;

  @ApiPropertyOptional({ enum: ['routine', 'urgent', 'stat'] })
  @IsOptional() @IsIn(['routine', 'urgent', 'stat'])
  priority?: 'routine' | 'urgent' | 'stat';

  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) to?: string;
}

export class LabHistoryQueryDto {
  @ApiProperty({ example: 'GLY', description: 'Code de l\'analyse (ou du composant : NFS-HB)' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(30)
  testCode: string;
}
