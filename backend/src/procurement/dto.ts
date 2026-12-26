import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsNumber, IsOptional, IsString, IsUUID,
  Matches, Max, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
const empty = ({ value }: { value: unknown }) => (value === '' ? undefined : value);
const upper = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim().toUpperCase() : value);
const bool = ({ value }: { value: unknown }) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : value);

export const PO_STATUSES = ['draft', 'sent', 'partially_received', 'received', 'cancelled'] as const;
export const PO_STATUS_FR: Record<string, string> = {
  draft: 'Brouillon', sent: 'Envoyée, en attente de livraison', partially_received: 'Reçue en partie', received: 'Reçue', cancelled: 'Annulée',
};

// ---------------- Fournisseurs ----------------

export class SupplierDto {
  @ApiProperty({ example: 'PHARMALAND' })
  @Transform(upper) @Matches(/^[A-Z0-9_-]{2,20}$/, { message: 'Code : 2 à 20 lettres, chiffres, « - » ou « _ »' })
  code: string;

  @ApiProperty({ example: 'Pharmaland Madagascar' })
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(150)
  name: string;

  @ApiPropertyOptional({ example: 'Mme RAHARISOA Voahangy (commerciale)' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150)
  contact?: string;

  @ApiPropertyOptional({ example: '+261 34 05 123 45' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30)
  phone?: string;

  @ApiPropertyOptional({ example: 'commandes@pharmaland.example.com' })
  @IsOptional() @Transform(empty) @IsEmail({}, { message: 'Adresse e-mail invalide' })
  email?: string;

  @ApiPropertyOptional({ example: 'Lot IVG 204, Antanimena, Antananarivo' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  address?: string;

  @ApiPropertyOptional({ example: '4000123456' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30)
  nif?: string;

  @ApiPropertyOptional({ example: '46900 11 2015 0 01234' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(30)
  stat?: string;

  @ApiPropertyOptional({ example: 5, description: 'Délai habituel entre la commande et la livraison (jours)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(180)
  leadTimeDays?: number;
}

export class UpdateSupplierDto {
  @ApiPropertyOptional({ example: 'Pharmaland Madagascar SA' }) @IsOptional() @Transform(trim) @IsString() @MinLength(2) @MaxLength(150) name?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(150) contact?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(30) phone?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(empty) @IsEmail({}, { message: 'Adresse e-mail invalide' }) email?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(500) address?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(30) nif?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(30) stat?: string;
  @ApiPropertyOptional({ example: 7 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(180) leadTimeDays?: number;
  @ApiPropertyOptional({ type: Boolean, description: 'false : fournisseur archivé (plus proposé)' }) @IsOptional() @IsBoolean() isActive?: boolean;
}

// ---------------- Commandes ----------------

export class OrderLineDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-medicament' })
  @IsUUID('all', { message: 'Identifiant de médicament invalide' })
  drugId: string;

  @ApiProperty({ example: 1000 })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @Min(1) @Max(1_000_000)
  quantity: number;

  @ApiPropertyOptional({ example: 60, description: 'Prix d\'achat unitaire (Ar) ; par défaut le dernier prix payé' })
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  unitCost?: number;
}

export class CreateOrderDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-fournisseur', description: 'Voir GET /procurement/suppliers' })
  @IsUUID('all', { message: 'Identifiant de fournisseur invalide' })
  supplierId: string;

  @ApiPropertyOptional({ type: [OrderLineDto], description: 'Vide avec fromSuggestions : true' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => OrderLineDto)
  lines?: OrderLineDto[];

  @ApiPropertyOptional({ type: Boolean, description: 'Reprendre les propositions de commande de ce fournisseur' })
  @IsOptional() @Transform(bool) @IsBoolean()
  fromSuggestions?: boolean;

  @ApiPropertyOptional({ example: 'PRO-2027-0042', description: 'N° de devis ou de proforma du fournisseur' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(60)
  supplierReference?: string;

  @ApiPropertyOptional({ example: 'Réassort mensuel' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  notes?: string;
}

export class UpdateOrderDto {
  @ApiPropertyOptional({ type: [OrderLineDto], description: 'Remplace toutes les lignes' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => OrderLineDto)
  lines?: OrderLineDto[];

  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(60) supplierReference?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(trim) @IsString() @MaxLength(1000) notes?: string;
}

export class OrdersQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: PO_STATUSES })
  @IsOptional() @Transform(empty) @IsIn(PO_STATUSES)
  status?: (typeof PO_STATUSES)[number];

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement les commandes ouvertes (brouillon, envoyée, reçue en partie)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  open?: boolean;

  @ApiPropertyOptional({ type: Boolean, description: 'Seulement les livraisons en retard' })
  @IsOptional() @Transform(bool) @IsBoolean()
  late?: boolean;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @Transform(empty) @IsUUID('all')
  supplierId?: string;

  @ApiPropertyOptional({ example: 'CMD-2026-000033' })
  @IsOptional() @Transform(empty) @IsString() @MaxLength(30)
  q?: string;
}

export class SuggestionsQueryDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Seulement les médicaments habituellement achetés chez ce fournisseur' })
  @IsOptional() @Transform(empty) @IsUUID('all')
  supplierId?: string;
}

export class SendOrderDto {
  @ApiPropertyOptional({ example: '2027-01-15', description: 'Livraison souhaitée ; par défaut aujourd\'hui + délai du fournisseur' })
  @IsOptional() @IsDateString({ strict: true }, { message: 'Date au format AAAA-MM-JJ' })
  expectedAt?: string;

  @ApiPropertyOptional({ type: Boolean, default: false, description: 'Envoyer le bon de commande (PDF) par e-mail au fournisseur' })
  @IsOptional() @Transform(bool) @IsBoolean()
  emailSupplier?: boolean;
}

export class ReasonDto {
  @ApiProperty({ example: 'Le fournisseur ne peut plus livrer ce produit' })
  @Transform(trim) @IsString() @MinLength(5, { message: 'Précisez le motif (5 caractères minimum)' }) @MaxLength(255)
  reason: string;
}

export class ReceiveLineDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-de-la-ligne-de-commande' })
  @IsUUID('all', { message: 'Identifiant de ligne invalide' })
  lineId: string;

  @ApiProperty({ example: 'CEF-2027-014', description: 'N° de lot inscrit sur la boîte' })
  @Transform(upper) @IsString() @MinLength(2) @MaxLength(50) @Matches(/^[A-Z0-9][A-Z0-9./-]*$/, { message: 'N° de lot : lettres, chiffres, « - », « / » ou « . »' })
  batchNo: string;

  @ApiProperty({ example: '2028-09-30' })
  @IsDateString({ strict: true }, { message: 'Date de péremption invalide (format AAAA-MM-JJ)' })
  expiryDate: string;

  @ApiProperty({ example: 100 })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @Min(1) @Max(1_000_000)
  quantity: number;

  @ApiPropertyOptional({ example: 2900, description: 'Prix facturé s\'il diffère de la commande' })
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(0)
  unitCost?: number;
}

export class ReceiveOrderDto {
  @ApiProperty({ example: 'BL MDK-77812', description: 'N° du bon de livraison' })
  @Transform(trim) @IsString() @MinLength(2) @MaxLength(100)
  deliveryNote: string;

  @ApiProperty({ type: [ReceiveLineDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ReceiveLineDto)
  lines: ReceiveLineDto[];
}

// ---------------- Inventaires ----------------

export class StartInventoryDto {
  @ApiPropertyOptional({ type: [String], description: 'Inventaire partiel : seulement ces médicaments (sinon tout le stock)' })
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true, message: 'Identifiant de médicament invalide' })
  drugIds?: string[];

  @ApiPropertyOptional({ example: 'Inventaire de fin d\'année' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500)
  notes?: string;
}

export class CountDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-lot' })
  @IsUUID('all', { message: 'Identifiant de lot invalide' })
  batchId: string;

  @ApiProperty({ example: 118, description: 'Quantité réellement comptée sur l\'étagère' })
  @Type(() => Number) @IsInt({ message: 'La quantité doit être un nombre entier' }) @Min(0) @Max(10_000_000)
  countedQty: number;

  @ApiPropertyOptional({ example: '2 boîtes abîmées retirées' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  note?: string;
}

export class CountsDto {
  @ApiProperty({ type: [CountDto] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => CountDto)
  counts: CountDto[];
}

export class ValidateInventoryDto {
  @ApiPropertyOptional({ example: 'Écarts expliqués : casse non déclarée en novembre', description: 'Obligatoire s\'il y a des écarts' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(1000)
  comment?: string;

  @ApiPropertyOptional({ type: Boolean, default: false, description: 'Lots non comptés considérés comme justes (inventaire partiel)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  uncountedAsExpected?: boolean;
}

export class SheetQueryDto {
  @ApiPropertyOptional({ type: Boolean, default: true, description: 'Sans la quantité attendue (comptage « à l\'aveugle », plus fiable)' })
  @IsOptional() @Transform(bool) @IsBoolean()
  blind?: boolean;
}
