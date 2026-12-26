import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

export const PRIORITIES = ['normal', 'priority', 'urgent', 'emergency'] as const;
export type Priority = (typeof PRIORITIES)[number];
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class CreateTicketDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient', description: 'Patient (id renvoyé par GET /patients)' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiPropertyOptional({ description: 'Médecin choisi (id renvoyé par GET /practitioners). Sinon, indiquer un service.' })
  @IsOptional() @IsUUID('all', { message: 'Identifiant de praticien invalide' })
  staffId?: string;

  @ApiPropertyOptional({ example: 'MG', description: 'Code du service (MG, PED, GYN…) si aucun médecin n\'est choisi' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20)
  departmentCode?: string;

  @ApiPropertyOptional({ enum: PRIORITIES, default: 'normal', description: 'normal, priority (enfant, personne âgée, femme enceinte), urgent, emergency' })
  @IsOptional() @IsIn(PRIORITIES)
  priority?: Priority;

  @ApiPropertyOptional({ example: 4, description: 'Niveau de tri, de 1 (le plus grave) à 5' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5)
  triageLevel?: number;

  @ApiPropertyOptional({ example: 'Fièvre depuis 2 jours' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  reason?: string;
}

export class QueueQueryDto {
  @ApiPropertyOptional({ example: '2026-12-22', description: 'Jour (par défaut : aujourd\'hui)' })
  @IsOptional() @IsDateString({ strict: true })
  date?: string;

  @ApiPropertyOptional({ description: 'Filtrer sur un praticien' })
  @IsOptional() @IsUUID('all')
  staffId?: string;

  @ApiPropertyOptional({ enum: ['active', 'all'], default: 'active', description: 'active : en attente, appelés et en consultation' })
  @IsOptional() @IsIn(['active', 'all'])
  view?: 'active' | 'all';
}

export class CallNextDto {
  @ApiPropertyOptional({ description: 'Praticien qui appelle (par défaut : l\'utilisateur connecté s\'il est médecin)' })
  @IsOptional() @IsUUID('all')
  staffId?: string;
}

export class TransferDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-medecin', description: 'Nouveau praticien (id renvoyé par GET /practitioners)' })
  @IsUUID('all', { message: 'Identifiant de praticien invalide' })
  staffId: string;

  @ApiPropertyOptional({ example: 'Avis du cardiologue' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  reason?: string;
}

export class ChangePriorityDto {
  @ApiProperty({ enum: PRIORITIES })
  @IsIn(PRIORITIES)
  priority: Priority;

  @ApiPropertyOptional({ example: 2, description: 'Niveau de tri, de 1 (le plus grave) à 5' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5)
  triageLevel?: number;
}
