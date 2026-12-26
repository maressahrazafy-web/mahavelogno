import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { PractitionersService } from './practitioners.service.js';
import { AvailabilityQueryDto, CreateAbsenceDto, PractitionersQueryDto, ReplaceScheduleDto } from './dto.js';

@ApiTags('Agendas')
@ApiBearerAuth()
@Controller('practitioners')
export class PractitionersController {
  constructor(private readonly practitioners: PractitionersService) {}

  @Get()
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Liste des praticiens (médecins, sages-femmes) et leurs jours de consultation' })
  list(@Query() q: PractitionersQueryDto) {
    return this.practitioners.list(q);
  }

  @Get(':id/availability')
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Créneaux libres d\'un praticien sur une période (heure de Madagascar)' })
  availability(@Param('id', new ParseUUIDPipe()) id: string, @Query() q: AvailabilityQueryDto) {
    return this.practitioners.availability(id, q);
  }

  @Get(':id/schedule')
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Horaires hebdomadaires de consultation' })
  schedule(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.practitioners.getSchedule(id);
  }

  @Put(':id/schedule')
  @Permissions('schedules:manage')
  @ApiOperation({ summary: 'Remplacer les horaires à partir d\'une date (un médecin ne modifie que les siens)' })
  replaceSchedule(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ReplaceScheduleDto, @CurrentUser() user: AuthUser) {
    return this.practitioners.replaceSchedule(id, dto, user);
  }

  @Get(':id/absences')
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Absences à venir (congés, formations…)' })
  absences(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.practitioners.listAbsences(id);
  }

  @Post(':id/absences')
  @Permissions('schedules:manage')
  @ApiOperation({ summary: 'Déclarer une absence (renvoie les RDV déjà pris à reporter)' })
  addAbsence(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CreateAbsenceDto, @CurrentUser() user: AuthUser) {
    return this.practitioners.addAbsence(id, dto, user);
  }

  @Delete(':id/absences/:absenceId')
  @Permissions('schedules:manage')
  @HttpCode(204)
  @ApiOperation({ summary: 'Supprimer une absence' })
  async removeAbsence(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('absenceId', new ParseUUIDPipe()) absenceId: string,
    @CurrentUser() user: AuthUser,
  ) {
    await this.practitioners.removeAbsence(id, absenceId, user);
  }
}
