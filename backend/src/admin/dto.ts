import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsDefined, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max,
  MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const lower = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toLowerCase() : value);
const bool = ({ value }: { value: unknown }) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : value);
const codes = ({ value }: { value: unknown }) => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v.trim().toUpperCase() : v)) : value);

export const STAFF_TYPES = ['doctor', 'nurse', 'midwife', 'pharmacist', 'lab_technician', 'biologist', 'radiologist', 'receptionist', 'cashier', 'finance', 'admin', 'director', 'other'] as const;
export const PHONE_RULE = /^\+?[0-9 ]{9,17}$/;

// ---------------------------------------------------------------------
// Comptes
// ---------------------------------------------------------------------
export class NewStaffDto {
  @ApiProperty({ enum: STAFF_TYPES, example: 'nurse' })
  @IsIn(STAFF_TYPES)
  staffType: (typeof STAFF_TYPES)[number];

  @ApiPropertyOptional({ example: 'Dr', description: 'Titre affiché (Dr, Pr…)' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20)
  title?: string;

  @ApiProperty({ example: 'RASOAMANANA' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(100)
  lastName: string;

  @ApiProperty({ example: 'Tiana' })
  @Transform(trim) @IsString() @MinLength(1) @MaxLength(100)
  firstName: string;

  @ApiPropertyOptional({ example: 'HOSP', description: 'Service (HOSP, LAB, PHAR…)' })
  @IsOptional() @Transform(upper) @IsString() @MaxLength(20)
  departmentCode?: string;

  @ApiPropertyOptional({ example: 'MG', description: 'Spécialité (médecins) : MG, PED, GYN, CARD' })
  @IsOptional() @Transform(upper) @IsString() @MaxLength(20)
  specialtyCode?: string;

  @ApiPropertyOptional({ example: 'ONIM-2231', description: 'N° d\'inscription à l\'Ordre' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(50)
  licenseNo?: string;
}

export class CreateUserDto {
  @ApiProperty({ example: 'infirmiere2@mahavelogno.mg' })
  @Transform(lower) @IsEmail({}, { message: 'Adresse e-mail invalide' }) @MaxLength(150)
  email: string;

  @ApiPropertyOptional({ example: '+261 34 01 000 99' })
  @IsOptional() @Transform(trim) @Matches(PHONE_RULE, { message: 'Numéro de téléphone invalide' })
  phone?: string;

  @ApiProperty({ type: [String], example: ['NURSE'], description: 'Rôles (GET /admin/roles)' })
  @Transform(codes) @IsArray() @ArrayMinSize(1, { message: 'Attribuez au moins un rôle' }) @ArrayMaxSize(5) @IsString({ each: true })
  roles: string[];

  @ApiPropertyOptional({ type: NewStaffDto, description: 'Nouvelle fiche du personnel liée au compte' })
  @IsOptional() @ValidateNested() @Type(() => NewStaffDto)
  staff?: NewStaffDto;

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-d-une-fiche-sans-compte', description: 'Ou : fiche du personnel existante, pas encore liée à un compte' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de fiche invalide' })
  staffId?: string;
}

export class UpdateUserDto {
  @ApiPropertyOptional({ example: 'nouvelle.adresse@mahavelogno.mg' })
  @IsOptional() @Transform(lower) @IsEmail({}, { message: 'Adresse e-mail invalide' }) @MaxLength(150)
  email?: string;

  @ApiPropertyOptional({ example: '+261 34 01 000 99' })
  @IsOptional() @Transform(trim) @Matches(PHONE_RULE, { message: 'Numéro de téléphone invalide' })
  phone?: string;

  @ApiPropertyOptional({ enum: ['fr', 'mg'], example: 'fr' })
  @IsOptional() @IsIn(['fr', 'mg'])
  preferredLanguage?: 'fr' | 'mg';
}

export class SetRolesDto {
  @ApiProperty({ type: [String], example: ['NURSE'] })
  @Transform(codes) @IsArray() @ArrayMinSize(1, { message: 'Un compte doit garder au moins un rôle (sinon : désactivez-le)' }) @ArrayMaxSize(5) @IsString({ each: true })
  roles: string[];
}

export class ReasonDto {
  @ApiProperty({ example: 'Départ de l\'établissement le 31/12/2026' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class UsersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'rakoto', description: 'E-mail ou nom' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ example: 'DOCTOR' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(30) role?: string;
  @ApiPropertyOptional({ enum: ['active', 'locked', 'disabled'] }) @IsOptional() @IsIn(['active', 'locked', 'disabled']) status?: 'active' | 'locked' | 'disabled';
}

// ---------------------------------------------------------------------
// Rôles
// ---------------------------------------------------------------------
export class SetPermissionsDto {
  @ApiProperty({ type: [String], example: ['patients:read', 'appointments:read'], description: 'Permissions (GET /admin/permissions)' })
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true })
  permissions: string[];
}

export class CreateRoleDto extends SetPermissionsDto {
  @ApiProperty({ example: 'SECRETARY', description: 'Code en majuscules (lettres, chiffres, _)' })
  @Transform(upper) @Matches(/^[A-Z][A-Z0-9_]{2,29}$/, { message: 'Code : 3 à 30 caractères, majuscules, chiffres ou _' })
  code: string;

  @ApiProperty({ example: 'Secrétariat médical' })
  @Transform(trim) @IsString() @MinLength(3) @MaxLength(100)
  name: string;

  @ApiPropertyOptional({ example: 'Prise de rendez-vous et accueil, sans accès au dossier médical' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  description?: string;
}

// ---------------------------------------------------------------------
// Paramétrage et référentiels
// ---------------------------------------------------------------------
export class SettingValueDto {
  @ApiProperty({ description: 'Nouvelle valeur (type selon le réglage : oui/non, nombre, ou objet)', example: true })
  @IsDefined({ message: 'Indiquez la nouvelle valeur (value)' })
  value: unknown;
}

export class ActDto {
  @ApiPropertyOptional({ example: 'Consultation de nuit' }) @IsOptional() @Transform(trim) @IsString() @MinLength(3) @MaxLength(150) name?: string;
  @ApiPropertyOptional({ example: 30000, description: 'Prix (Ar). Les factures déjà émises gardent l\'ancien prix' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000) price?: number;
  @ApiPropertyOptional({ enum: ['consultation', 'procedure', 'nursing', 'room_day', 'certificate', 'administrative', 'other'] })
  @IsOptional() @IsIn(['consultation', 'procedure', 'nursing', 'room_day', 'certificate', 'administrative', 'other']) category?: string;
  @ApiPropertyOptional({ example: 'MG' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(20) specialtyCode?: string;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() isActive?: boolean;
}

export class CreateActDto extends ActDto {
  @ApiProperty({ example: 'CONS-NUIT' }) @Transform(upper) @Matches(/^[A-Z0-9][A-Z0-9-]{1,19}$/, { message: 'Code : 2 à 20 caractères, majuscules, chiffres ou -' }) code: string;
  @ApiProperty({ example: 'Consultation de nuit' }) @Transform(trim) @IsString() @MinLength(3) @MaxLength(150) declare name: string;
  @ApiProperty({ example: 30000 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000) declare price: number;
  @ApiProperty({ enum: ['consultation', 'procedure', 'nursing', 'room_day', 'certificate', 'administrative', 'other'], example: 'consultation' })
  @IsIn(['consultation', 'procedure', 'nursing', 'room_day', 'certificate', 'administrative', 'other']) declare category: string;
}

export class DrugDto {
  @ApiPropertyOptional({ example: 'Paracétamol 500 mg' }) @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional({ example: 120, description: 'Prix de vente unitaire (Ar)' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000) unitPrice?: number;
  @ApiPropertyOptional({ example: 500, description: 'Seuil de commande' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1_000_000) reorderLevel?: number;
  @ApiPropertyOptional({ type: Boolean, description: 'Médicament essentiel (alerte prioritaire)' }) @IsOptional() @Transform(bool) @IsBoolean() isCritical?: boolean;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() requiresPrescription?: boolean;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() isControlled?: boolean;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() isActive?: boolean;
}

export class CreateDrugDto extends DrugDto {
  @ApiProperty({ example: 'DICLO50' }) @Transform(upper) @Matches(/^[A-Z0-9][A-Z0-9-]{1,19}$/, { message: 'Code : 2 à 20 caractères, majuscules, chiffres ou -' }) code: string;
  @ApiProperty({ example: 'Diclofénac 50 mg' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(150) declare name: string;
  @ApiProperty({ example: 'diclofénac' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(150) dci: string;
  @ApiProperty({ example: 'comprimé' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(50) form: string;
  @ApiPropertyOptional({ example: '50 mg' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(50) strength?: string;
  @ApiProperty({ example: 'comprimé', description: 'Unité de délivrance' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(30) dispensingUnit: string;
  @ApiPropertyOptional({ example: 'oral' }) @IsOptional() @IsIn(['oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'vaginal', 'ophthalmic', 'otic', 'nasal', 'sublingual', 'other']) defaultRoute?: string;
  @ApiPropertyOptional({ example: 'Anti-inflammatoire non stéroïdien' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) therapeuticClass?: string;
  @ApiProperty({ example: 150 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(10_000_000) declare unitPrice: number;
}

export class InsurerDto {
  @ApiPropertyOptional({ example: 'Mutuelle des enseignants' }) @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional({ enum: ['insurance', 'mutual', 'employer', 'ngo', 'state', 'other'] }) @IsOptional() @IsIn(['insurance', 'mutual', 'employer', 'ngo', 'state', 'other']) insurerType?: string;
  @ApiPropertyOptional({ example: 80, description: 'Prise en charge par défaut (%)' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) defaultCoveragePct?: number;
  @ApiPropertyOptional({ example: '+261 20 22 000 00' }) @IsOptional() @Transform(trim) @Matches(PHONE_RULE, { message: 'Numéro de téléphone invalide' }) phone?: string;
  @ApiPropertyOptional({ example: 'contact@mutuelle.mg' }) @IsOptional() @Transform(lower) @IsEmail({}, { message: 'Adresse e-mail invalide' }) email?: string;
  @ApiPropertyOptional({ example: 'Lot II M 85, Antananarivo' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(300) address?: string;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() isActive?: boolean;
}

export class CreateInsurerDto extends InsurerDto {
  @ApiProperty({ example: 'MUT-ENS' }) @Transform(upper) @Matches(/^[A-Z0-9][A-Z0-9-]{1,19}$/, { message: 'Code : 2 à 20 caractères, majuscules, chiffres ou -' }) code: string;
  @ApiProperty({ example: 'Mutuelle des enseignants' }) @Transform(trim) @IsString() @MinLength(2) @MaxLength(150) declare name: string;
  @ApiProperty({ enum: ['insurance', 'mutual', 'employer', 'ngo', 'state', 'other'], example: 'mutual' }) @IsIn(['insurance', 'mutual', 'employer', 'ngo', 'state', 'other']) declare insurerType: string;
  @ApiProperty({ example: 80 }) @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100) declare defaultCoveragePct: number;
}

export const ROOM_TYPES = ['standard', 'double', 'private', 'vip', 'icu', 'maternity', 'pediatric', 'isolation', 'observation'] as const;

export class RoomDto {
  @ApiPropertyOptional({ enum: ROOM_TYPES }) @IsOptional() @IsIn(ROOM_TYPES) roomType?: (typeof ROOM_TYPES)[number];
  @ApiPropertyOptional({ example: '1er étage' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(20) floor?: string;
  @ApiPropertyOptional({ example: 'HOSP' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(20) departmentCode?: string;
  @ApiPropertyOptional({ example: 'CH-PRIV', description: 'Acte « journée » facturé (GET /admin/acts?category=room_day)' }) @IsOptional() @Transform(upper) @IsString() @MaxLength(20) dailyActCode?: string;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() isActive?: boolean;
}

export class CreateRoomDto extends RoomDto {
  @ApiProperty({ example: '104' }) @Transform(upper) @Matches(/^[A-Z0-9-]{1,10}$/, { message: 'N° de chambre : 1 à 10 caractères' }) roomNo: string;
  @ApiProperty({ enum: ROOM_TYPES, example: 'double' }) @IsIn(ROOM_TYPES) declare roomType: (typeof ROOM_TYPES)[number];
  @ApiProperty({ example: 'CH-STD' }) @Transform(upper) @IsString() @MaxLength(20) declare dailyActCode: string;
  @ApiProperty({ type: [String], example: ['104-A', '104-B'], description: 'Lits de la chambre' })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(12) @Transform(codes) @Matches(/^[A-Z0-9-]{1,10}$/, { each: true, message: 'Nom de lit : 1 à 10 caractères' })
  beds: string[];
}

export class AddBedDto {
  @ApiProperty({ example: '104-C' }) @Transform(upper) @Matches(/^[A-Z0-9-]{1,10}$/, { message: 'Nom de lit : 1 à 10 caractères' }) label: string;
}

export class CatalogPriceDto {
  @ApiPropertyOptional({ example: 9000, description: 'Prix (Ar)' }) @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0) @Max(100_000_000) price?: number;
  @ApiPropertyOptional({ example: 4, description: 'Analyses : délai de rendu cible (h)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(720) turnaroundHours?: number;
  @ApiPropertyOptional({ example: 'À jeun depuis 6 h', description: 'Imagerie : consignes de préparation' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(500) preparation?: string;
  @ApiPropertyOptional({ type: Boolean }) @IsOptional() @Transform(bool) @IsBoolean() isActive?: boolean;
}

export class CatalogQueryDto {
  @ApiPropertyOptional({ example: 'cons' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) q?: string;
  @ApiPropertyOptional({ example: 'consultation' }) @IsOptional() @IsString() @MaxLength(30) category?: string;
  @ApiPropertyOptional({ type: Boolean, description: 'Inclure les éléments désactivés' }) @IsOptional() @Transform(bool) @IsBoolean() includeInactive?: boolean;
}

// ---------------------------------------------------------------------
// Journal d'audit
// ---------------------------------------------------------------------
export const AUDIT_ACTIONS = ['create', 'read', 'update', 'delete', 'export', 'print', 'login', 'logout', 'login_failed', 'permission_denied'] as const;

export class AuditQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: '2026-12-22', description: 'Début (inclus). Par défaut : 7 derniers jours' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) to?: string;
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-de-l-utilisateur' }) @IsOptional() @IsUUID('all') userId?: string;
  @ApiPropertyOptional({ example: 'dr.rakotomalala@mahavelogno.mg', description: 'Ou l\'e-mail de l\'utilisateur' }) @IsOptional() @Transform(lower) @IsString() @MaxLength(150) userEmail?: string;
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-patient' }) @IsOptional() @IsUUID('all') patientId?: string;
  @ApiPropertyOptional({ enum: AUDIT_ACTIONS }) @IsOptional() @IsIn(AUDIT_ACTIONS) action?: (typeof AUDIT_ACTIONS)[number];
  @ApiPropertyOptional({ example: 'prescriptions', description: 'Table ou objet (patients, prescriptions, invoices, settings…)' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(60) entity?: string;
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-de-l-objet' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(100) entityId?: string;
}

export class AuditExportQueryDto extends AuditQueryDto {
  @ApiPropertyOptional({ enum: ['xlsx', 'csv'], default: 'xlsx' }) @IsOptional() @IsIn(['xlsx', 'csv']) format?: 'xlsx' | 'csv';
}

export class PeriodDto {
  @ApiPropertyOptional({ example: '2026-12-01' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) to?: string;
}
