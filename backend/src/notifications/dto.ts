import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsIn, IsObject, IsOptional, IsString, IsUUID, Length, Matches, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../common/pagination.js';

const empty = ({ value }: { value: unknown }) => (value === '' ? undefined : value);
const bool = ({ value }: { value: unknown }) => (value === true || value === 'true' ? true : value === false || value === 'false' ? false : value);

export const MESSAGE_STATUSES = ['queued', 'sending', 'sent', 'delivered', 'failed', 'cancelled'] as const;
export const STATUS_FR: Record<string, string> = {
  queued: 'En attente', sending: 'En cours d\'envoi', sent: 'Envoyé', delivered: 'Reçu par le destinataire', failed: 'Échec', cancelled: 'Annulé',
};
export const CHANNEL_FR: Record<string, string> = { sms: 'SMS', email: 'E-mail', whatsapp: 'WhatsApp', push: 'Notification mobile' };

export class MessagesQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ enum: MESSAGE_STATUSES, example: 'failed' })
  @IsOptional() @Transform(empty) @IsIn(MESSAGE_STATUSES)
  status?: (typeof MESSAGE_STATUSES)[number];

  @ApiPropertyOptional({ enum: ['sms', 'email'] })
  @IsOptional() @Transform(empty) @IsIn(['sms', 'email'])
  channel?: 'sms' | 'email';

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional() @Transform(empty) @IsUUID('all', { message: 'Identifiant de patient invalide' })
  patientId?: string;

  @ApiPropertyOptional({ example: '0341234', description: 'Numéro ou adresse (début ou partie)' })
  @IsOptional() @Transform(empty) @IsString() @MaxLength(100)
  q?: string;

  @ApiPropertyOptional({ example: '2026-12-01', description: 'Créés à partir du (heure de Madagascar)' })
  @IsOptional() @Transform(empty) @IsDateString({}, { message: 'Date au format AAAA-MM-JJ' })
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31' })
  @IsOptional() @Transform(empty) @IsDateString({}, { message: 'Date au format AAAA-MM-JJ' })
  to?: string;
}

export class StatsQueryDto {
  @ApiPropertyOptional({ example: '2026-12', description: 'Mois (AAAA-MM), le mois en cours par défaut' })
  @IsOptional() @Transform(empty) @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'Mois au format AAAA-MM' })
  month?: string;
}

export class DispatchQueryDto {
  @ApiPropertyOptional({ type: Boolean, default: false, description: 'Envoyer même pendant les heures de silence' })
  @IsOptional() @Transform(bool) @IsBoolean()
  ignoreQuietHours?: boolean;
}

export class TestMessageDto {
  @ApiProperty({ enum: ['sms', 'email'], example: 'sms' })
  @IsIn(['sms', 'email'], { message: 'Canal : sms ou email' })
  channel: 'sms' | 'email';

  @ApiProperty({ example: '034 00 000 00', description: 'Votre numéro ou votre adresse e-mail' })
  @IsString() @Length(5, 200)
  recipient: string;

  @ApiPropertyOptional({ example: 'Test d\'envoi depuis le Centre Médical Mahavelogno.' })
  @IsOptional() @IsString() @Length(1, 600)
  text?: string;
}

export class TemplateParamsDto {
  @ApiProperty({ example: 'APPT_REMINDER_24H' }) @Matches(/^[A-Z0-9_]{3,60}$/) code: string;
  @ApiProperty({ enum: ['sms', 'email'] }) @IsIn(['sms', 'email']) channel: 'sms' | 'email';
  @ApiProperty({ enum: ['fr', 'mg'] }) @IsIn(['fr', 'mg']) language: 'fr' | 'mg';
}

export class UpdateTemplateDto {
  @ApiPropertyOptional({ example: 'Rappel : rendez-vous demain à {{appointment.time}}', description: 'E-mail seulement' })
  @IsOptional() @IsString() @Length(1, 200)
  subject?: string;

  @ApiProperty({ example: 'Rappel : RDV demain {{appointment.time}} au Centre Médical Mahavelogno avec {{doctor.name}}.' })
  @IsString() @Length(5, 4000)
  body: string;

  @ApiPropertyOptional({ type: Boolean, example: true })
  @IsOptional() @IsBoolean()
  isActive?: boolean;
}

export class PreviewTemplateDto extends TemplateParamsDto {
  @ApiPropertyOptional({ description: 'Texte à essayer ; sinon celui enregistré' })
  @IsOptional() @IsString() @Length(1, 4000)
  body?: string;

  @ApiPropertyOptional()
  @IsOptional() @IsString() @Length(1, 200)
  subject?: string;
}

/** Accusé de réception : format simple, ou format Orange (deliveryInfoNotification). */
export class DeliveryReceiptDto {
  @ApiPropertyOptional({ example: 'SIM-3f2a9c01b4d7', description: 'Référence renvoyée par la passerelle à l\'envoi' })
  @IsOptional() @IsString() @MaxLength(100)
  ref?: string;

  @ApiPropertyOptional({ enum: ['delivered', 'failed'] })
  @IsOptional() @IsIn(['delivered', 'failed'])
  status?: 'delivered' | 'failed';

  @ApiPropertyOptional({ example: 'Numéro injoignable' })
  @IsOptional() @IsString() @MaxLength(300)
  error?: string;

  @ApiPropertyOptional({ description: 'Format Orange', example: { deliveryInfo: { address: 'tel:+261341234567', deliveryStatus: 'DeliveredToTerminal' }, callbackData: 'id-du-message' } })
  @IsOptional() @IsObject()
  deliveryInfoNotification?: { deliveryInfo?: { address?: string; deliveryStatus?: string }; callbackData?: string };
}
