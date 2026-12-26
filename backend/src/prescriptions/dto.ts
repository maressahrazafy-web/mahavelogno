import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID,
  Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
export const ROUTES = ['oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'vaginal', 'ophthalmic', 'otic', 'nasal', 'sublingual', 'other'] as const;

export class PrescriptionLineDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-medicament', description: 'Médicament (id renvoyé par GET /drugs)' })
  @IsUUID('all', { message: 'Identifiant de médicament invalide' })
  drugId: string;

  @ApiProperty({ example: '1 comprimé' })
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(50)
  dose: string;

  @ApiPropertyOptional({ enum: ROUTES, example: 'oral', description: 'Voie (par défaut : celle du médicament)' })
  @IsOptional() @IsIn(ROUTES)
  route?: (typeof ROUTES)[number];

  @ApiProperty({ example: '3 fois par jour' })
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(50)
  frequency: string;

  @ApiPropertyOptional({ example: 3, description: 'Prises par jour (sert au plan d\'administration en hospitalisation)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(24)
  timesPerDay?: number;

  @ApiPropertyOptional({ example: 5, description: 'Durée du traitement, en jours' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365)
  durationDays?: number;

  @ApiProperty({ example: 15, description: 'Quantité à délivrer, en unités (comprimés, sachets, flacons…)' })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.5) @Max(10000)
  quantity: number;

  @ApiPropertyOptional({ example: 'Pendant les repas' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  instructions?: string;

  @ApiPropertyOptional({ default: true, description: 'Le pharmacien peut délivrer un générique' })
  @IsOptional() @IsBoolean()
  isSubstitutable?: boolean;

  @ApiPropertyOptional({ default: false, description: '« Si besoin » (ex. antalgique en cas de douleur)' })
  @IsOptional() @IsBoolean()
  isPrn?: boolean;
}

export class CreatePrescriptionDto {
  @ApiProperty({ type: [PrescriptionLineDto] })
  @IsArray() @ArrayMinSize(1, { message: 'L\'ordonnance doit contenir au moins un médicament' }) @ArrayMaxSize(15)
  @ValidateNested({ each: true }) @Type(() => PrescriptionLineDto)
  lines: PrescriptionLineDto[];

  @ApiPropertyOptional({ example: 'Revoir dans 7 jours si persistance de la fièvre' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  notes?: string;

  @ApiPropertyOptional({ example: '2027-03-22', description: 'Fin de validité (par défaut : 3 mois)' })
  @IsOptional() @IsDateString({ strict: true })
  validUntil?: string;

  @ApiPropertyOptional({
    example: 'Allergie ancienne et douteuse, réaction discutée avec le patient',
    description: 'Justification obligatoire pour passer outre une alerte bloquante (allergie, contre-indication)',
  })
  @IsOptional() @Transform(trim) @IsString() @MinLength(10, { message: 'Justification trop courte (10 caractères minimum)' }) @MaxLength(500)
  overrideReason?: string;
}

export class CheckPrescriptionDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiProperty({ example: ['REMPLACEZ-par-l-id-du-medicament'], description: 'Médicaments envisagés (id renvoyés par GET /drugs)' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(15) @IsUUID('all', { each: true, message: 'Identifiant de médicament invalide' })
  drugIds: string[];
}

export class CancelPrescriptionDto {
  @ApiProperty({ example: 'Erreur de prescription' })
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(255)
  reason: string;
}
