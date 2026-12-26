import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { CreateVitalsDto } from '../patients/dto.js';
import { CreatePrescriptionDto } from '../prescriptions/dto.js';
import { ConsultationsService } from './consultations.service.js';
import {
  AddDiagnosisDto, AddendumDto, CancelConsultationDto, CloseConsultationDto, ConsultationsQueryDto, CreateCertificateDto,
  CreateImagingRequestDto, CreateLabRequestDto, OpenConsultationDto, UpdateConsultationDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Consultations')
@ApiBearerAuth()
@Controller('consultations')
export class ConsultationsController {
  constructor(private readonly consultations: ConsultationsService) {}

  @Post()
  @Permissions('consultations:create')
  @ApiOperation({ summary: 'Ouvrir une consultation (le ticket de file d\'attente passe « en consultation »)' })
  @ApiBody({ type: OpenConsultationDto, examples: {
    'Depuis la file d\'attente': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', queueTicketId: 'REMPLACEZ-par-l-id-du-ticket' } },
    'Sans ticket': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', reason: 'Fièvre et maux de tête depuis 2 jours' } },
  } })
  open(@Body() dto: OpenConsultationDto, @CurrentUser() user: AuthUser) {
    return this.consultations.open(dto, user);
  }

  @Get()
  @Permissions('consultations:read')
  @ApiOperation({ summary: 'Consultations (par patient, médecin, statut ou période ; « mine=true » : les miennes)' })
  list(@Query() q: ConsultationsQueryDto, @CurrentUser() user: AuthUser) {
    return this.consultations.list(q, user);
  }

  @Get(':id')
  @Permissions('consultations:read')
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'accès, inscrite au journal d\'audit' })
  @ApiOperation({ summary: 'Compte rendu complet : constantes, diagnostics, ordonnances, certificats, examens, compléments' })
  findOne(@Param('id', ID) id: string, @CurrentUser() user: AuthUser, @Headers('x-access-purpose') purpose?: string) {
    return this.consultations.findOne(id, user, purpose?.slice(0, 200));
  }

  @Patch(':id')
  @Permissions('consultations:create')
  @ApiOperation({ summary: 'Saisir ou compléter : anamnèse, examen clinique, observations, conclusion' })
  update(@Param('id', ID) id: string, @Body() dto: UpdateConsultationDto, @CurrentUser() user: AuthUser) {
    return this.consultations.update(id, dto, user);
  }

  @Post(':id/vitals')
  @Permissions('vitals:write')
  @ApiOperation({ summary: 'Constantes prises pendant la consultation (IMC calculé)' })
  vitals(@Param('id', ID) id: string, @Body() dto: CreateVitalsDto, @CurrentUser() user: AuthUser) {
    return this.consultations.addVitals(id, dto, user);
  }

  @Post(':id/diagnoses')
  @Permissions('consultations:create')
  @ApiOperation({ summary: 'Ajouter un diagnostic CIM-10 (le premier est principal par défaut)' })
  addDiagnosis(@Param('id', ID) id: string, @Body() dto: AddDiagnosisDto, @CurrentUser() user: AuthUser) {
    return this.consultations.addDiagnosis(id, dto, user);
  }

  @Delete(':id/diagnoses/:diagnosisId')
  @Permissions('consultations:create')
  @ApiOperation({ summary: 'Retirer un diagnostic (consultation en cours)' })
  removeDiagnosis(@Param('id', ID) id: string, @Param('diagnosisId', ID) diagnosisId: string, @CurrentUser() user: AuthUser) {
    return this.consultations.removeDiagnosis(id, diagnosisId, user);
  }

  @Post(':id/prescriptions')
  @Permissions('prescriptions:create')
  @ApiOperation({
    summary: 'Rédiger une ordonnance (contrôle des allergies et des interactions)',
    description: 'Une alerte bloquante (allergie, contre-indication) renvoie 422 avec le détail : corrigez, ou renvoyez avec « overrideReason ». Les avertissements sont renvoyés dans « alerts ».',
  })
  @ApiBody({ type: CreatePrescriptionDto, examples: {
    'Paludisme simple (adulte)': { value: { lines: [
      { drugId: 'REMPLACEZ-par-l-id-du-medicament (ALU20)', dose: '4 comprimés', frequency: '2 fois par jour', timesPerDay: 2, durationDays: 3, quantity: 24, instructions: 'Prendre avec un repas ou du lait' },
      { drugId: 'REMPLACEZ-par-l-id-du-medicament (PARA500)', dose: '2 comprimés', frequency: '3 fois par jour si fièvre', durationDays: 3, quantity: 18, isPrn: true },
    ], notes: 'Revenir si la fièvre persiste après 3 jours' } },
    'Avec justification d\'une alerte': { value: { lines: [
      { drugId: 'REMPLACEZ-par-l-id-du-medicament', dose: '1 gélule', frequency: '3 fois par jour', durationDays: 7, quantity: 21 },
    ], overrideReason: 'Allergie ancienne et douteuse, réaction discutée avec le patient' } },
  } })
  prescribe(@Param('id', ID) id: string, @Body() dto: CreatePrescriptionDto, @CurrentUser() user: AuthUser) {
    return this.consultations.prescribe(id, dto, user);
  }

  @Post(':id/certificates')
  @Permissions('certificates:create')
  @ApiOperation({ summary: 'Établir un certificat (texte type rempli automatiquement)' })
  @ApiBody({ type: CreateCertificateDto, examples: {
    'Arrêt de travail': { value: { certificateType: 'sick_leave', restDays: 3 } },
    'Aptitude': { value: { certificateType: 'fitness' } },
  } })
  certificate(@Param('id', ID) id: string, @Body() dto: CreateCertificateDto, @CurrentUser() user: AuthUser) {
    return this.consultations.addCertificate(id, dto, user);
  }

  @Post(':id/lab-requests')
  @Permissions('lab:request')
  @ApiOperation({ summary: 'Demander des analyses de laboratoire (tarifs figés à la demande)' })
  lab(@Param('id', ID) id: string, @Body() dto: CreateLabRequestDto, @CurrentUser() user: AuthUser) {
    return this.consultations.requestLab(id, dto, user);
  }

  @Post(':id/imaging-requests')
  @Permissions('imaging:request')
  @ApiOperation({ summary: 'Demander un examen d\'imagerie' })
  imaging(@Param('id', ID) id: string, @Body() dto: CreateImagingRequestDto, @CurrentUser() user: AuthUser) {
    return this.consultations.requestImaging(id, dto, user);
  }

  @Post(':id/close')
  @HttpCode(200)
  @Permissions('consultations:close')
  @ApiOperation({ summary: 'Clôturer (au moins un diagnostic ; ticket terminé, RDV honoré ; plus modifiable ensuite)' })
  @ApiBody({ type: CloseConsultationDto, required: false, examples: {
    'Avec conclusion': { value: { conclusion: 'Paludisme simple. Traitement ambulatoire, contrôle si persistance de la fièvre.', followUpDate: '2027-01-05' } },
    'Sans modification': { value: {} },
  } })
  close(@Param('id', ID) id: string, @Body() dto: CloseConsultationDto, @CurrentUser() user: AuthUser) {
    return this.consultations.close(id, dto ?? {}, user);
  }

  @Post(':id/addenda')
  @Permissions('consultations:create')
  @ApiOperation({ summary: 'Ajouter un complément à une consultation clôturée (ex. résultat reçu)' })
  addendum(@Param('id', ID) id: string, @Body() dto: AddendumDto, @CurrentUser() user: AuthUser) {
    return this.consultations.addAddendum(id, dto, user);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Permissions('consultations:create')
  @ApiOperation({ summary: 'Annuler une consultation ouverte par erreur (sans ordonnance ni examen) ; le patient retourne en salle d\'attente' })
  cancel(@Param('id', ID) id: string, @Body() dto: CancelConsultationDto, @CurrentUser() user: AuthUser) {
    return this.consultations.cancel(id, dto.reason, user);
  }
}
