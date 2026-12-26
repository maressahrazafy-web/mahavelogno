import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsOptional } from 'class-validator';

export class PeriodQueryDto {
  @ApiPropertyOptional({ example: '2026-12-01', description: 'Début (inclus). Par défaut : 1er jour du mois' })
  @IsOptional() @IsDateString({ strict: true }, { message: 'Date de début invalide (AAAA-MM-JJ)' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-22', description: 'Fin (incluse). Par défaut : aujourd\'hui' })
  @IsOptional() @IsDateString({ strict: true }, { message: 'Date de fin invalide (AAAA-MM-JJ)' })
  to?: string;

  @ApiPropertyOptional({ type: Boolean, default: true, description: 'Comparer à la période précédente de même durée' })
  @IsOptional() @Transform(({ value }) => !(value === false || value === 'false')) @IsBoolean()
  compare?: boolean;
}

export const DATASETS = ['dashboard', 'consultations', 'invoices', 'payments', 'dispensations', 'stock-movements', 'stock'] as const;
export type Dataset = (typeof DATASETS)[number];

export class ExportQueryDto extends PeriodQueryDto {
  @ApiPropertyOptional({ enum: ['xlsx', 'csv'], default: 'xlsx', description: 'xlsx : Excel ; csv : séparateur « ; » (Excel français)' })
  @IsOptional() @IsIn(['xlsx', 'csv'])
  format?: 'xlsx' | 'csv';
}
