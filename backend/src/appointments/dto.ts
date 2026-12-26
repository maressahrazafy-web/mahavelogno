import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';
import { PRIORITIES, type Priority } from '../queue/dto.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);
export const CHANNELS = ['phone', 'walk_in', 'web', 'mobile', 'sms', 'email', 'whatsapp'] as const;
export const APPT_STATUSES = ['pending_validation', 'planned', 'confirmed', 'checked_in', 'completed', 'cancelled', 'rescheduled', 'no_show'] as const;

export class CreateAppointmentDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient', description: 'Patient (id renvoyé par GET /patients)' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-medecin', description: 'Praticien (id renvoyé par GET /practitioners)' })
  @IsUUID('all', { message: 'Identifiant de praticien invalide' })
  staffId: string;

  @ApiProperty({ example: '2026-12-28', description: 'Date (heure de Madagascar)' })
  @IsDateString({ strict: true }, { message: 'Date invalide (format AAAA-MM-JJ)' })
  date: string;

  @ApiProperty({ example: '09:00', description: 'Heure de début (HH:MM). Prenez un créneau libre de GET /practitioners/{id}/availability' })
  @Matches(HHMM, { message: 'Heure invalide (format HH:MM)' })
  time: string;

  @ApiPropertyOptional({ example: 20, description: 'Durée en minutes (par défaut : durée prévue dans l\'agenda du praticien)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(5) @Max(240)
  durationMinutes?: number;

  @ApiProperty({ enum: CHANNELS, example: 'phone', description: 'Comment le RDV a été demandé' })
  @IsIn(CHANNELS, { message: `Canal : ${CHANNELS.join(', ')}` })
  channel: (typeof CHANNELS)[number];

  @ApiPropertyOptional({ example: 'Suivi de la tension' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  reason?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional() @IsBoolean()
  isUrgent?: boolean;

  @ApiPropertyOptional({ default: false, description: 'Surbooking : ajouter un RDV sur un créneau déjà pris (dans la limite prévue par l\'agenda)' })
  @IsOptional() @IsBoolean()
  overbook?: boolean;

  @ApiPropertyOptional({ default: true, description: 'Préparer le SMS de confirmation et le rappel 24 h avant' })
  @IsOptional() @IsBoolean()
  sendSms?: boolean;
}

export class AppointmentsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ example: '2026-12-22', description: 'Un jour précis (sinon utiliser from/to)' })
  @IsOptional() @IsDateString({ strict: true })
  date?: string;

  @ApiPropertyOptional({ example: '2026-12-22' })
  @IsOptional() @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional() @IsDateString({ strict: true })
  to?: string;

  @ApiPropertyOptional() @IsOptional() @IsUUID('all') staffId?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID('all') patientId?: string;

  @ApiPropertyOptional({ enum: APPT_STATUSES })
  @IsOptional() @IsIn(APPT_STATUSES)
  status?: (typeof APPT_STATUSES)[number];
}

export class CancelAppointmentDto {
  @ApiProperty({ example: 'Le patient ne peut pas venir' })
  @Transform(trim) @IsString() @MinLength(3, { message: 'Indiquez le motif d\'annulation' }) @MaxLength(255)
  reason: string;
}

export class RescheduleDto {
  @ApiProperty({ example: '2026-12-29' })
  @IsDateString({ strict: true }, { message: 'Date invalide (format AAAA-MM-JJ)' })
  date: string;

  @ApiProperty({ example: '10:00' })
  @Matches(HHMM, { message: 'Heure invalide (format HH:MM)' })
  time: string;

  @ApiPropertyOptional({ description: 'Autre praticien (par défaut : le même)' })
  @IsOptional() @IsUUID('all')
  staffId?: string;

  @ApiPropertyOptional({ example: 'Absence du médecin' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  reason?: string;
}

export class CheckInDto {
  @ApiPropertyOptional({ enum: PRIORITIES, description: 'Par défaut : urgente si le RDV est marqué urgent' })
  @IsOptional() @IsIn(PRIORITIES)
  priority?: Priority;

  @ApiPropertyOptional({ example: 4 })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5)
  triageLevel?: number;
}

export class CreateWaitlistDto {
  @ApiProperty({ example: 'REMPLACEZ-par-l-id-du-patient' })
  @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId: string;

  @ApiPropertyOptional({ description: 'Praticien souhaité' })
  @IsOptional() @IsUUID('all')
  staffId?: string;

  @ApiPropertyOptional({ example: 'CARD', description: 'Ou spécialité souhaitée (MG, PED, GYN, CARD…)' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20)
  specialty?: string;

  @ApiPropertyOptional({ example: '2026-12-23' })
  @IsOptional() @IsDateString({ strict: true })
  preferredFrom?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional() @IsDateString({ strict: true })
  preferredTo?: string;

  @ApiPropertyOptional({ example: 'Accepte un créneau tôt le matin' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(255)
  reason?: string;
}
