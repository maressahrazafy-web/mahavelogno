import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID, Matches, Max,
  MaxLength, Min, MinLength, NotEquals, ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const bool = ({ value }: { value: unknown }) => value === true || value === 'true';

// ---------------------------------------------------------------------
// Délivrance
// ---------------------------------------------------------------------
export class DispenseLineDto {
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-de-la-ligne-d-ordonnance', description: 'Ligne d\'ordonnance servie (absent pour une vente libre)' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de ligne d\'ordonnance invalide' })
  prescriptionLineId?: string;

  @ApiPropertyOptional({
    example: 'REMPLACEZ-par-l-id-du-medicament',
    description: 'Vente libre : médicament délivré. Ordonnance : seulement pour une substitution (même DCI)',
  })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de médicament invalide' })
  drugId?: string;

  @ApiProperty({ example: 15, description: 'Quantité en unités de délivrance (comprimés, flacons…)' })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @Min(1) @Max(10000)
  quantity: number;

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-lot', description: 'Lot imposé. Par défaut : le lot qui expire le premier (FEFO)' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de lot invalide' })
  batchId?: string;
}

export class PrepareDispensationDto {
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-de-l-ordonnance', description: 'Absent : vente libre au comptoir' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant d\'ordonnance invalide' })
  prescriptionId?: string;

  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-patient', description: 'Vente libre : patient (facultatif, permet le contrôle des allergies)' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId?: string;

  @ApiPropertyOptional({ type: [DispenseLineDto], description: 'Ordonnance : absent = tout ce qui reste à servir et qui est en stock' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30)
  @ValidateNested({ each: true }) @Type(() => DispenseLineDto)
  lines?: DispenseLineDto[];

  @ApiPropertyOptional({ type: Boolean, default: false, description: 'true : délivrer tout de suite (sans étape de mise de côté)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  deliverNow?: boolean;

  @ApiPropertyOptional({ example: 'Allergie notée par erreur selon la patiente, vérifiée avec le Dr RAKOTOMALALA', description: 'Obligatoire si une alerte bloquante est détectée à la délivrance' })
  @IsOptional() @Transform(trim) @IsString() @MinLength(10, { message: 'La justification doit faire au moins 10 caractères' }) @MaxLength(1000)
  overrideReason?: string;

  @ApiPropertyOptional({ example: 'Conseils donnés : à prendre au milieu du repas' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  notes?: string;
}

export class CancelDispensationDto {
  @ApiProperty({ example: 'Le patient ne s\'est pas présenté' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class ReturnLineDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-de-la-ligne-de-delivrance' })
  @IsUUID('all', { message: 'Identifiant de ligne de délivrance invalide' })
  dispensationLineId: string;

  @ApiProperty({ example: 5 })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @Min(1)
  quantity: number;
}

export class ReturnDto {
  @ApiProperty({ type: [ReturnLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => ReturnLineDto)
  lines: ReturnLineDto[];

  @ApiProperty({ example: 'Traitement arrêté par le médecin, boîte non ouverte' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export const TO_SERVE = ['to_serve', 'all'] as const;

export class PharmacyPrescriptionsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: 'rakotobe', description: 'Nom du patient, n° de dossier ou n° d\'ordonnance' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;

  @ApiPropertyOptional({ enum: TO_SERVE, default: 'to_serve', description: 'to_serve : ordonnances valides restant à servir' })
  @IsOptional() @IsIn(TO_SERVE)
  scope?: (typeof TO_SERVE)[number];
}

export const DISPENSATION_STATUSES = ['prepared', 'awaiting_payment', 'dispensed', 'cancelled'] as const;

export class DispensationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: DISPENSATION_STATUSES })
  @IsOptional() @IsIn(DISPENSATION_STATUSES)
  status?: (typeof DISPENSATION_STATUSES)[number];

  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') prescriptionId?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) from?: string;
  @ApiPropertyOptional({ example: '2026-12-22' }) @IsOptional() @IsDateString({ strict: true }) to?: string;
}

// ---------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------
export const STOCK_FILTERS = ['all', 'alert', 'out', 'low', 'expiring'] as const;

export class StockQueryDto {
  @ApiPropertyOptional({ example: 'para', description: 'Code, nom ou DCI' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ enum: STOCK_FILTERS, default: 'all', description: 'alert : rupture ou sous le seuil ; expiring : lot qui expire dans 90 jours' })
  @IsOptional() @IsIn(STOCK_FILTERS)
  filter?: (typeof STOCK_FILTERS)[number];
}

export class ReceiptLineDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-medicament' })
  @IsUUID('all', { message: 'Identifiant de médicament invalide' })
  drugId: string;

  @ApiProperty({ example: 'PAR-270115-01', description: 'N° de lot inscrit sur la boîte' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(50) @Matches(/^[A-Z0-9][A-Z0-9./-]*$/, { message: 'N° de lot : lettres, chiffres, « - », « / » ou « . »' })
  batchNo: string;

  @ApiProperty({ example: '2028-12-31' })
  @IsDateString({ strict: true }, { message: 'Date de péremption invalide (format AAAA-MM-JJ)' })
  expiryDate: string;

  @ApiProperty({ example: 1000 })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @Min(1) @Max(1_000_000)
  quantity: number;

  @ApiProperty({ example: 45, description: 'Prix d\'achat unitaire (Ariary)' })
  @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  unitCost: number;
}

export class ReceiptDto {
  @ApiPropertyOptional({ example: 'REMPLACEZ-par-l-id-du-fournisseur', description: 'Voir GET /pharmacy/suppliers' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de fournisseur invalide' })
  supplierId?: string;

  @ApiPropertyOptional({ example: 'BL n° 2026-4471' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(200)
  reference?: string;

  @ApiProperty({ type: [ReceiptLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => ReceiptLineDto)
  lines: ReceiptLineDto[];
}

export const ADJUST_TYPES = ['loss', 'expired_destruction', 'return_supplier', 'inventory_adjustment'] as const;

export class AdjustBatchDto {
  @ApiProperty({ enum: ADJUST_TYPES, example: 'loss', description: 'Perte ou casse, destruction de périmés, retour fournisseur, écart d\'inventaire' })
  @IsIn(ADJUST_TYPES)
  type: (typeof ADJUST_TYPES)[number];

  @ApiProperty({ example: -2, description: 'Négatif pour une sortie ; un écart d\'inventaire peut être positif' })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @NotEquals(0, { message: 'La quantité ne peut pas être 0' })
  @Min(-1_000_000) @Max(1_000_000)
  quantity: number;

  @ApiProperty({ example: 'Flacons cassés lors du rangement' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class QuarantineDto {
  @ApiProperty({ type: Boolean, example: true, description: 'true : lot bloqué (rappel, doute qualité) ; false : débloqué' })
  @Transform(bool) @IsBoolean()
  quarantined: boolean;

  @ApiProperty({ example: 'Rappel de lot du fabricant (courrier du 20/12/2026)' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}
