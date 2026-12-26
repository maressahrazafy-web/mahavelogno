import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { AppointmentsService } from './appointments.service.js';
import {
  AppointmentsQueryDto, CancelAppointmentDto, CheckInDto, CreateAppointmentDto, CreateWaitlistDto, RescheduleDto,
} from './dto.js';

@ApiTags('Rendez-vous')
@ApiBearerAuth()
@Controller('appointments')
export class AppointmentsController {
  constructor(private readonly appointments: AppointmentsService) {}

  @Get()
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Rendez-vous (par jour, période, praticien, patient ou statut)' })
  list(@Query() q: AppointmentsQueryDto) {
    return this.appointments.list(q);
  }

  @ApiBody({ type: CreateAppointmentDto, examples: {
    'Rendez-vous par téléphone': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', staffId: 'REMPLACEZ-par-l-id-du-medecin', date: '2026-12-28', time: '09:00', channel: 'phone', reason: 'Suivi de la tension' } },
    'Surbooking (créneau déjà pris)': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', staffId: 'REMPLACEZ-par-l-id-du-medecin', date: '2026-12-28', time: '09:00', channel: 'walk_in', overbook: true, isUrgent: true } },
  } })
  @Post()
  @Permissions('appointments:create')
  @ApiOperation({ summary: 'Prendre un rendez-vous (contrôle des horaires, absences et chevauchements ; SMS préparés)' })
  create(@Body() dto: CreateAppointmentDto, @CurrentUser() user: AuthUser) {
    return this.appointments.create(dto, user);
  }

  @Get('waitlist')
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Liste d\'attente (patients sans créneau convenable)' })
  waitlist() {
    return this.appointments.listWaitlist();
  }

  @ApiBody({ type: CreateWaitlistDto, examples: {
    'Par spécialité': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', specialty: 'CARD', preferredFrom: '2026-12-23', preferredTo: '2026-12-31', reason: 'Accepte un créneau tôt le matin' } },
    'Médecin précis': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', staffId: 'REMPLACEZ-par-l-id-du-medecin' } },
  } })
  @Post('waitlist')
  @Permissions('appointments:create')
  @ApiOperation({ summary: 'Inscrire un patient sur la liste d\'attente' })
  addWaitlist(@Body() dto: CreateWaitlistDto) {
    return this.appointments.addWaitlist(dto);
  }

  @Patch('waitlist/:id/booked')
  @HttpCode(204)
  @Permissions('appointments:update')
  @ApiOperation({ summary: 'Retirer de la liste d\'attente : un RDV a été trouvé' })
  async waitlistBooked(@Param('id', new ParseUUIDPipe()) id: string) {
    await this.appointments.closeWaitlist(id, 'booked');
  }

  @Patch('waitlist/:id/cancel')
  @HttpCode(204)
  @Permissions('appointments:update')
  @ApiOperation({ summary: 'Retirer de la liste d\'attente : demande abandonnée' })
  async waitlistCancel(@Param('id', new ParseUUIDPipe()) id: string) {
    await this.appointments.closeWaitlist(id, 'cancelled');
  }

  @Get(':id')
  @Permissions('appointments:read')
  @ApiOperation({ summary: 'Détail d\'un rendez-vous, avec ses SMS' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.appointments.findOne(id);
  }

  @Patch(':id/validate')
  @Permissions('appointments:validate')
  @ApiOperation({ summary: 'Valider une demande reçue par SMS, WhatsApp ou l\'application' })
  validate(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) {
    return this.appointments.validate(id, user);
  }

  @Patch(':id/confirm')
  @Permissions('appointments:update')
  @ApiOperation({ summary: 'Le patient a confirmé sa venue' })
  confirm(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.appointments.confirm(id);
  }

  @Patch(':id/cancel')
  @Permissions('appointments:update')
  @ApiOperation({ summary: 'Annuler (renvoie les patients de la liste d\'attente qui pourraient prendre la place)' })
  cancel(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CancelAppointmentDto) {
    return this.appointments.cancel(id, dto);
  }

  @ApiBody({ type: RescheduleDto, examples: {
    'Même médecin, autre créneau': { value: { date: '2026-12-29', time: '10:00', reason: 'Demande du patient' } },
    'Autre médecin': { value: { date: '2026-12-29', time: '10:00', staffId: 'REMPLACEZ-par-l-id-du-medecin', reason: 'Absence du médecin' } },
  } })
  @Post(':id/reschedule')
  @Permissions('appointments:update')
  @ApiOperation({ summary: 'Reporter à un autre créneau (l\'ancien RDV reste dans l\'historique)' })
  reschedule(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: RescheduleDto, @CurrentUser() user: AuthUser) {
    return this.appointments.reschedule(id, dto, user);
  }

  @ApiBody({ type: CheckInDto, required: false, examples: {
    'Arrivée normale': { value: {} },
    'Arrivée en urgence': { value: { priority: 'urgent', triageLevel: 2 } },
  } })
  @Post(':id/check-in')
  @Permissions('appointments:update', 'queue:manage')
  @ApiOperation({ summary: 'Arrivée du patient : ticket de file d\'attente créé' })
  checkIn(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CheckInDto, @CurrentUser() user: AuthUser) {
    return this.appointments.checkIn(id, dto, user);
  }

  @Patch(':id/no-show')
  @Permissions('appointments:update')
  @ApiOperation({ summary: 'Patient non venu' })
  noShow(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.appointments.noShow(id);
  }
}
