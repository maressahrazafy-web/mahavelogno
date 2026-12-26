import { ApiProperty, ApiPropertyOptional, PartialType, OmitType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString,
  Length, Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
/** Téléphone malgache ou international : +261 34 12 345 67 -> +261341234567 */
const phone = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.replace(/[\s.-]/g, '') : value);
const PHONE = /^\+?\d{9,15}$/;

export const SEXES = ['M', 'F', 'O'] as const;
export const MARITAL = ['single', 'married', 'divorced', 'widowed', 'cohabiting', 'unknown'] as const;

export class PatientContactDto {
  @ApiProperty({ example: 'RAKOTO Vola' })
  @Transform(trim) @IsString() @Length(2, 150)
  fullName: string;

  @ApiProperty({ example: 'Mère' })
  @Transform(trim) @IsString() @Length(2, 50)
  relationship: string;

  @ApiProperty({ example: '+261341234567' })
  @Transform(phone) @Matches(PHONE, { message: 'Numéro de téléphone invalide' })
  phone: string;

  @ApiPropertyOptional({ default: false, example: true, description: 'Obligatoire (au moins un) pour un patient mineur' })
  @IsOptional() @IsBoolean()
  isLegalGuardian?: boolean;
}

export class CreatePatientDto {
  @ApiProperty({ example: 'RAZAFY' })
  @Transform(upper) @IsString() @Length(2, 100)
  lastName: string;

  @ApiProperty({ example: 'Hery Nirina' })
  @Transform(trim) @IsString() @Length(1, 100)
  firstName: string;

  @ApiProperty({ example: '1980-04-12', description: 'Date de naissance (AAAA-MM-JJ)' })
  @IsDateString({ strict: true }, { message: 'Date de naissance invalide (format AAAA-MM-JJ)' })
  dob: string;

  @ApiPropertyOptional({ default: false, description: 'Date de naissance approximative' })
  @IsOptional() @IsBoolean()
  dobIsEstimated?: boolean;

  @ApiProperty({ enum: SEXES })
  @IsIn(SEXES, { message: 'Sexe : M, F ou O' })
  sex: (typeof SEXES)[number];

  @ApiPropertyOptional({ example: '101252000123', description: 'Numéro de CIN (12 chiffres, unique)' })
  @IsOptional() @Transform(trim) @Matches(/^\d{12}$/, { message: 'Le numéro de CIN comporte 12 chiffres' })
  nationalId?: string;

  @ApiPropertyOptional({ example: '+261341234567' })
  @IsOptional() @Transform(phone) @Matches(PHONE, { message: 'Numéro de téléphone invalide' })
  phone?: string;

  @ApiPropertyOptional({ example: '+261331234567' })
  @IsOptional() @Transform(phone) @Matches(PHONE, { message: 'Numéro de téléphone invalide' })
  phoneAlt?: string;

  @ApiPropertyOptional({ example: 'patient@exemple.mg' })
  @IsOptional() @IsEmail({}, { message: 'Adresse e-mail invalide' })
  email?: string;

  @ApiPropertyOptional({ example: 'Lot IV G 12' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(300)
  address?: string;

  @ApiPropertyOptional({ example: 'Ambanidia' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  fokontany?: string;

  @ApiPropertyOptional({ example: 'Antananarivo' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  city?: string;

  @ApiPropertyOptional({ example: 'Analamanga' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  region?: string;

  @ApiPropertyOptional({ example: 'Enseignante' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  occupation?: string;

  @ApiPropertyOptional({ enum: MARITAL })
  @IsOptional() @IsIn(MARITAL)
  maritalStatus?: (typeof MARITAL)[number];

  @ApiPropertyOptional({ enum: ['fr', 'mg'], default: 'fr' })
  @IsOptional() @IsIn(['fr', 'mg'])
  preferredLanguage?: 'fr' | 'mg';

  @ApiPropertyOptional({ type: [PatientContactDto], description: 'Obligatoire pour un mineur (tuteur légal)' })
  @IsOptional() @IsArray() @ArrayMaxSize(5) @ValidateNested({ each: true }) @Type(() => PatientContactDto)
  contacts?: PatientContactDto[];

  @ApiProperty({ description: 'Consentement au traitement des données (RGPD), recueilli à l\'accueil' })
  @IsBoolean()
  consentDataProcessing: boolean;

  @ApiPropertyOptional({ description: 'Accepte de recevoir des SMS (rappels de RDV)', default: true })
  @IsOptional() @IsBoolean()
  consentSms?: boolean;
}

/** Modification de l'identité : tous les champs sont facultatifs. */
export class UpdatePatientDto extends PartialType(
  OmitType(CreatePatientDto, ['contacts', 'consentDataProcessing', 'consentSms'] as const),
) {}

export class SearchPatientsDto extends PaginationQueryDto {
  @ApiPropertyOptional({ description: 'Nom, prénom, n° patient, téléphone ou CIN. Plusieurs mots possibles.', example: 'razafy hery' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: SEXES })
  @IsOptional() @IsIn(SEXES)
  sex?: (typeof SEXES)[number];
}

export class DuplicateCheckDto {
  @ApiProperty({ example: 'RAZAFI' }) @Transform(trim) @IsString() @MinLength(2) lastName: string;
  @ApiProperty({ example: 'Hery' }) @Transform(trim) @IsString() @MinLength(1) firstName: string;
  @ApiPropertyOptional({ example: '1968-03-14' }) @IsOptional() @IsDateString({ strict: true }, { message: 'Date invalide (format AAAA-MM-JJ)' }) dob?: string;
  @ApiPropertyOptional({ example: '+261341234501' }) @IsOptional() @Transform(phone) @IsString() phone?: string;
  @ApiPropertyOptional({ example: '101231000001' }) @IsOptional() @Transform(trim) @IsString() nationalId?: string;
}

export class CreateVitalsDto {
  @ApiPropertyOptional({ example: 120, description: 'Tension systolique (mmHg)' })
  @IsOptional() @IsInt() @Min(40) @Max(300) systolicBp?: number;
  @ApiPropertyOptional({ example: 80, description: 'Tension diastolique (mmHg)' })
  @IsOptional() @IsInt() @Min(20) @Max(200) diastolicBp?: number;
  @ApiPropertyOptional({ example: 72, description: 'Pouls (battements/min)' })
  @IsOptional() @IsInt() @Min(20) @Max(300) heartRate?: number;
  @ApiPropertyOptional({ example: 16, description: 'Fréquence respiratoire (/min)' })
  @IsOptional() @IsInt() @Min(4) @Max(80) respRate?: number;
  @ApiPropertyOptional({ example: 37.2, description: 'Température (°C)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(30) @Max(45) temperatureC?: number;
  @ApiPropertyOptional({ example: 98, description: 'Saturation en oxygène (%)' })
  @IsOptional() @IsInt() @Min(50) @Max(100) spo2?: number;
  @ApiPropertyOptional({ example: 70.5, description: 'Poids (kg)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.3) @Max(400) weightKg?: number;
  @ApiPropertyOptional({ example: 172, description: 'Taille (cm)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 1 }) @Min(20) @Max(250) heightCm?: number;
  @ApiPropertyOptional({ example: 0.95, description: 'Glycémie (g/L)' })
  @IsOptional() @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.1) @Max(10) glycemiaGL?: number;
  @ApiPropertyOptional({ example: 2, description: 'Douleur (0 à 10)' })
  @IsOptional() @IsInt() @Min(0) @Max(10) painScore?: number;
  @ApiPropertyOptional({ example: 'Patient calme, bien hydraté' }) @IsOptional() @IsString() @MaxLength(1000) notes?: string;
}

export const ALLERGEN_TYPES = ['drug', 'food', 'environment', 'other'] as const;
export const SEVERITIES = ['mild', 'moderate', 'severe', 'life_threatening'] as const;

export class CreateAllergyDto {
  @ApiProperty({ enum: ALLERGEN_TYPES }) @IsIn(ALLERGEN_TYPES) allergenType: (typeof ALLERGEN_TYPES)[number];
  @ApiProperty({ example: 'amoxicilline', description: 'Pour un médicament : la DCI' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim().toLowerCase() : value)) @IsString() @Length(2, 150)
  substance: string;
  @ApiPropertyOptional({ example: 'Urticaire' }) @IsOptional() @IsString() @MaxLength(500) reaction?: string;
  @ApiProperty({ enum: SEVERITIES }) @IsIn(SEVERITIES) severity: (typeof SEVERITIES)[number];
}

export class MedicalRecordQueryDto {
  @ApiPropertyOptional({ type: Number, description: 'Nombre d\'éléments récents par rubrique', default: 10 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50)
  limit: number = 10;
}
