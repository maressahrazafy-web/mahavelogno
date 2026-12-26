import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Max, MaxLength, Min,
  MinLength, ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const bool = ({ value }: { value: unknown }) => value === true || value === 'true';

export const SOURCE_TYPES = ['consultation', 'lab_request_item', 'imaging_request', 'medical_certificate', 'dispensation_line'] as const;
export type SourceType = (typeof SOURCE_TYPES)[number];
export const PAYMENT_METHODS = ['cash', 'mvola', 'orange_money', 'airtel_money', 'card', 'bank_transfer', 'cheque'] as const;

export class BillableItemRefDto {
  @ApiProperty({ enum: SOURCE_TYPES, example: 'consultation' })
  @IsIn(SOURCE_TYPES)
  sourceType: SourceType;

  @ApiProperty({ example: 'REMPLACEZ-par-l-id-renvoye-par-billable' })
  @IsUUID('all', { message: 'Identifiant de prestation invalide' })
  sourceId: string;
}

export class ExtraActDto {
  @ApiProperty({ example: 'INJ', description: 'Code d\'un acte du tarif (GET /billing/acts) : INJ, PANS, PERF…' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(20)
  actCode: string;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100)
  quantity?: number;
}

export class CreateInvoiceDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiPropertyOptional({ type: [BillableItemRefDto], description: 'Prestations à facturer (GET /billing/patients/{id}/billable). Absent : toutes' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => BillableItemRefDto)
  items?: BillableItemRefDto[];

  @ApiPropertyOptional({ type: [ExtraActDto], description: 'Actes ajoutés à la main (injection, pansement…)' })
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => ExtraActDto)
  extraActs?: ExtraActDto[];

  @ApiPropertyOptional({ type: Boolean, default: true, description: 'Appliquer la prise en charge de l\'assurance du patient' })
  @IsOptional() @Transform(bool) @IsBoolean()
  useInsurance?: boolean;

  @ApiPropertyOptional({ example: 10, description: 'Remise en % (responsable financier seulement)' })
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100)
  discountPct?: number;

  @ApiPropertyOptional({ example: 'Indigent, accord de la direction' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(5, { message: 'Motif de la remise : 5 caractères minimum' }) @MaxLength(255)
  discountReason?: string;

  @ApiPropertyOptional({ example: 'Paiement en deux fois accepté' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  notes?: string;
}

export class DiscountDto {
  @ApiProperty({ example: 50, description: 'Remise en % du sous-total' })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0.01) @Max(100)
  discountPct: number;

  @ApiProperty({ example: 'Patient indigent, accord de la direction' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Motif de la remise : 5 caractères minimum' }) @MaxLength(255)
  reason: string;
}

export class CancelInvoiceDto {
  @ApiProperty({ example: 'Facture faite sur le mauvais patient' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class PaymentDto {
  @ApiProperty({ enum: PAYMENT_METHODS, example: 'cash' })
  @IsIn(PAYMENT_METHODS)
  method: (typeof PAYMENT_METHODS)[number];

  @ApiProperty({ example: 20000, description: 'Montant encaissé (Ar), au plus le reste à payer' })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1) @Max(100_000_000)
  amount: number;

  @ApiPropertyOptional({ example: 50000, description: 'Espèces : somme remise par le patient (la monnaie à rendre est calculée)' })
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1)
  amountTendered?: number;

  @ApiPropertyOptional({ example: '034 12 345 67', description: 'Mobile money : numéro du payeur (MVola 034/038, Orange 032/037, Airtel 033)' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30)
  payerPhone?: string;

  @ApiPropertyOptional({ example: 'MP261222.1530.A12345', description: 'Référence de la transaction (SMS de l\'opérateur, ticket du terminal, n° de chèque)' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(4) @MaxLength(100)
  providerRef?: string;
}

export class RefundDto {
  @ApiProperty({ example: 5000 })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1)
  amount: number;

  @ApiProperty({ example: 'Analyse annulée par le médecin' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;

  @ApiPropertyOptional({ enum: PAYMENT_METHODS, description: 'Par défaut : le moyen du paiement d\'origine' })
  @IsOptional() @IsIn(PAYMENT_METHODS)
  method?: (typeof PAYMENT_METHODS)[number];

  @ApiPropertyOptional({ example: 'MP261222.1700.R00001' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  providerRef?: string;
}

export class OpenSessionDto {
  @ApiProperty({ example: 50000, description: 'Fond de caisse (Ar)' })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  openingFloat: number;

  @ApiPropertyOptional({ example: 'CAISSE-1' })
  @IsOptional() @Transform(upper) @IsString() @MinLength(2) @MaxLength(30)
  registerLabel?: string;
}

export class CloseSessionDto {
  @ApiProperty({ example: 152000, description: 'Espèces comptées dans le tiroir (Ar)' })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  declaredCash: number;

  @ApiPropertyOptional({ example: 'Écart : billet de 2 000 Ar déchiré, mis de côté' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  notes?: string;
}

export const INVOICE_STATUSES = ['draft', 'issued', 'partially_paid', 'paid', 'cancelled'] as const;

export class InvoicesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: INVOICE_STATUSES }) @IsOptional() @IsIn(INVOICE_STATUSES) status?: (typeof INVOICE_STATUSES)[number];
  @ApiPropertyOptional({ type: Boolean, description: 'Seulement les factures non soldées' }) @IsOptional() @Transform(bool) @IsBoolean() unpaid?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;
  @ApiPropertyOptional({ example: 'FAC-2026' }) @IsOptional() @Transform(trim) @IsString() @MaxLength(40) q?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) to?: string;
}

export class SessionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: ['open', 'closed', 'validated'] }) @IsOptional() @IsIn(['open', 'closed', 'validated']) status?: 'open' | 'closed' | 'validated';
}

export class DailyReportQueryDto {
  @ApiPropertyOptional({ example: '2026-12-22', description: 'Par défaut : aujourd\'hui' })
  @IsOptional() @IsDateString({ strict: true }) date?: string;
}
