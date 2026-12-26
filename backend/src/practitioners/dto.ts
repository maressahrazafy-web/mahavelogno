import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsDateString, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;
const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value);

export class PractitionersQueryDto {
  @ApiPropertyOptional({ example: 'MG', description: 'Code de spécialité : MG, PED, GYN, CARD…' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(20)
  specialty?: string;

  @ApiPropertyOptional({ example: 'rakoto', description: 'Recherche sur le nom' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(100)
  q?: string;
}

export class ScheduleBlockDto {
  @ApiProperty({ example: 1, description: 'Jour : 1 = lundi … 7 = dimanche' })
  @Type(() => Number) @IsInt() @Min(1) @Max(7)
  weekday: number;

  @ApiProperty({ example: '08:00', description: 'Heure de début (HH:MM)' })
  @Matches(HHMM, { message: 'Heure de début invalide (format HH:MM)' })
  startTime: string;

  @ApiProperty({ example: '12:00', description: 'Heure de fin (HH:MM)' })
  @Matches(HHMM, { message: 'Heure de fin invalide (format HH:MM)' })
  endTime: string;

  @ApiProperty({ example: 20, description: 'Durée d\'un rendez-vous, en minutes' })
  @Type(() => Number) @IsInt() @Min(5) @Max(240)
  slotMinutes: number;

  @ApiPropertyOptional({ example: 2, default: 0, description: 'Rendez-vous supplémentaires tolérés par créneau (surbooking)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10)
  maxOverbook?: number;
}

export class ReplaceScheduleDto {
  @ApiPropertyOptional({ example: '2027-01-04', description: 'Date d\'entrée en vigueur (par défaut : aujourd\'hui)' })
  @IsOptional() @IsDateString({ strict: true })
  validFrom?: string;

  @ApiProperty({
    type: [ScheduleBlockDto],
    example: [
      { weekday: 1, startTime: '08:00', endTime: '12:00', slotMinutes: 20, maxOverbook: 2 },
      { weekday: 1, startTime: '14:00', endTime: '17:00', slotMinutes: 20, maxOverbook: 2 },
      { weekday: 3, startTime: '08:00', endTime: '12:00', slotMinutes: 20, maxOverbook: 2 },
    ],
  })
  @IsArray() @ArrayMaxSize(30) @ValidateNested({ each: true }) @Type(() => ScheduleBlockDto)
  blocks: ScheduleBlockDto[];
}

export class CreateAbsenceDto {
  @ApiProperty({ example: '2027-01-11T08:00', description: 'Début (heure de Madagascar, AAAA-MM-JJTHH:MM)' })
  @Matches(LOCAL_DT, { message: 'Début invalide (format AAAA-MM-JJTHH:MM)' })
  startsAt: string;

  @ApiProperty({ example: '2027-01-15T18:00', description: 'Fin (heure de Madagascar, AAAA-MM-JJTHH:MM)' })
  @Matches(LOCAL_DT, { message: 'Fin invalide (format AAAA-MM-JJTHH:MM)' })
  endsAt: string;

  @ApiPropertyOptional({ example: 'Congés annuels' })
  @IsOptional() @Transform(trim) @IsString() @MaxLength(150)
  reason?: string;
}

export class AvailabilityQueryDto {
  @ApiPropertyOptional({ example: '2026-12-28', description: 'Premier jour (par défaut : aujourd\'hui)' })
  @IsOptional() @IsDateString({ strict: true })
  from?: string;

  @ApiPropertyOptional({ type: Number, example: 7, default: 7, description: 'Nombre de jours (1 à 31)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(31)
  days: number = 7;

  @ApiPropertyOptional({ example: 'false', default: 'false', description: 'true : inclure les créneaux pris, passés ou en absence' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true')
  all?: boolean;
}
