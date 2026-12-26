import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { CurrentUser, Permissions, Public } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { QueueService } from './queue.service.js';
import { CallNextDto, ChangePriorityDto, CreateTicketDto, QueueQueryDto, TransferDto } from './dto.js';

@ApiTags('File d\'attente')
@ApiBearerAuth()
@Controller('queue')
export class QueueController {
  constructor(private readonly queue: QueueService) {}

  @Get()
  @Permissions('queue:read')
  @ApiOperation({ summary: 'File d\'attente du jour, dans l\'ordre d\'appel (urgences d\'abord)' })
  list(@Query() q: QueueQueryDto) {
    return this.queue.list(q);
  }

  @Public()
  @SkipThrottle()
  @Get('display')
  @ApiOperation({ summary: 'Écran de la salle d\'attente (sans connexion, aucun nom de patient)' })
  display() {
    return this.queue.display();
  }

  @Get('stats')
  @Permissions('queue:read')
  @ApiQuery({ name: 'date', required: false, example: '2026-12-22' })
  @ApiOperation({ summary: 'Statistiques du jour par médecin : patients vus, temps d\'attente moyen' })
  stats(@Query('date') date?: string) {
    return this.queue.stats(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined);
  }

  @ApiBody({ type: CreateTicketDto, examples: {
    'Patient sans RDV, vers un service': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', departmentCode: 'MG', priority: 'normal', reason: 'Fièvre depuis 2 jours' } },
    'Vers un médecin précis': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', staffId: 'REMPLACEZ-par-l-id-du-medecin', reason: 'Toux' } },
    'Urgence vitale': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', departmentCode: 'MG', priority: 'emergency', triageLevel: 1, reason: 'Détresse respiratoire' } },
  } })
  @Post('tickets')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Donner un ticket à un patient sans rendez-vous (pour un RDV : POST /appointments/{id}/check-in)' })
  create(@Body() dto: CreateTicketDto, @CurrentUser() user: AuthUser) {
    return this.queue.create(dto, user);
  }

  @Get('tickets/:id')
  @Permissions('queue:read')
  @ApiOperation({ summary: 'Détail d\'un ticket' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queue.findOne(id);
  }

  @ApiBody({ type: CallNextDto, examples: {
    'Le médecin connecté appelle': { value: {} },
    'Pour un autre médecin': { value: { staffId: 'REMPLACEZ-par-l-id-du-medecin' } },
  } })
  @Post('call-next')
  @HttpCode(200)
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Appeler le patient suivant (le médecin connecté, ou celui indiqué)' })
  callNext(@Body() dto: CallNextDto, @CurrentUser() user: AuthUser) {
    return this.queue.callNext(dto, user);
  }

  @Patch('tickets/:id/recall')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Rappeler un patient déjà appelé' })
  recall(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queue.recall(id);
  }

  @Patch('tickets/:id/start')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Début de la consultation' })
  start(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queue.start(id);
  }

  @Patch('tickets/:id/finish')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Fin de la consultation (le RDV lié passe à « honoré »)' })
  finish(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queue.finish(id);
  }

  @Patch('tickets/:id/absent')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Patient absent à l\'appel (le RDV lié passe à « non honoré »)' })
  absent(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queue.markAbsent(id);
  }

  @Patch('tickets/:id/cancel')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Annuler un ticket (patient reparti)' })
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.queue.cancel(id);
  }

  @Patch('tickets/:id/priority')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Changer la priorité (tri des urgences)' })
  priority(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: ChangePriorityDto) {
    return this.queue.changePriority(id, dto);
  }

  @Post('tickets/:id/transfer')
  @Permissions('queue:manage')
  @ApiOperation({ summary: 'Orienter vers un autre praticien (nouveau ticket, l\'heure d\'arrivée est conservée)' })
  transfer(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: TransferDto, @CurrentUser() user: AuthUser) {
    return this.queue.transfer(id, dto, user);
  }
}
