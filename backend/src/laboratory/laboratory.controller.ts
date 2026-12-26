import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { LaboratoryService } from './laboratory.service.js';
import {
  CancelLabRequestDto, CollectSamplesDto, CorrectResultDto, EnterResultsDto, LabHistoryQueryDto, LabRequestsQueryDto, RejectSampleDto,
  ValidateResultsDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Laboratoire')
@ApiBearerAuth()
@Controller('lab')
export class LaboratoryController {
  constructor(private readonly lab: LaboratoryService) {}

  @Get('requests')
  @Permissions('lab:read')
  @ApiOperation({ summary: 'Liste de travail du laboratoire (urgences d\'abord) ; « stage » : à prélever, réceptionner, saisir, valider' })
  list(@Query() q: LabRequestsQueryDto, @CurrentUser() user: AuthUser) {
    return this.lab.list(q, user);
  }

  @Get('requests/:id')
  @Permissions('lab:read')
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'accès, inscrite au journal d\'audit' })
  @ApiOperation({ summary: 'Détail : échantillons, analyses, normes du patient, résultats (non validés : laboratoire seulement)' })
  findOne(@Param('id', ID) id: string, @CurrentUser() user: AuthUser, @Headers('x-access-purpose') purpose?: string) {
    return this.lab.findOne(id, user, purpose?.slice(0, 200));
  }

  @Post('requests/:id/samples')
  @Permissions('lab:collect')
  @ApiOperation({ summary: 'Enregistrer les prélèvements : renvoie les étiquettes à code-barres à imprimer' })
  @ApiBody({ type: CollectSamplesDto, examples: {
    'Tous les prélèvements nécessaires': { value: {} },
    'Seulement le sang': { value: { specimenTypes: ['blood'] } },
  } })
  collect(@Param('id', ID) id: string, @Body() dto: CollectSamplesDto, @CurrentUser() user: AuthUser) {
    return this.lab.collect(id, dto, user);
  }

  @Patch('samples/:id/receive')
  @Permissions('lab:enter_results')
  @ApiOperation({ summary: 'Réception de l\'échantillon au laboratoire' })
  receive(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.lab.receive(id, user);
  }

  @Patch('samples/:id/reject')
  @Permissions('lab:enter_results')
  @ApiOperation({ summary: 'Échantillon non conforme (hémolysé, insuffisant…) : un nouveau prélèvement sera nécessaire' })
  reject(@Param('id', ID) id: string, @Body() dto: RejectSampleDto, @CurrentUser() user: AuthUser) {
    return this.lab.reject(id, dto, user);
  }

  @Post('requests/:id/results')
  @HttpCode(200)
  @Permissions('lab:enter_results')
  @ApiOperation({ summary: 'Saisir des résultats (normes et alertes calculées) ; une nouvelle saisie remplace la précédente tant qu\'elle n\'est pas validée' })
  @ApiBody({ type: EnterResultsDto, examples: {
    'Paludisme (TDR)': { value: { results: [{ testCode: 'TDR', value: 'Positif' }] } },
    'Numération (NFS)': { value: { results: [{ testCode: 'NFS-HB', value: 11.2 }, { testCode: 'NFS-GB', value: '7,8' }, { testCode: 'NFS-PLQ', value: 95 }] } },
    'Glycémie à jeun': { value: { results: [{ testCode: 'GLY', value: 1.32, comment: 'Patient à jeun depuis 12 h' }] } },
  } })
  enter(@Param('id', ID) id: string, @Body() dto: EnterResultsDto, @CurrentUser() user: AuthUser) {
    return this.lab.enterResults(id, dto, user);
  }

  @Post('requests/:id/validate')
  @HttpCode(200)
  @Permissions('lab:validate')
  @ApiOperation({ summary: 'Validation biologique (par une autre personne que celle qui a saisi) ; résultat critique : alerte au médecin' })
  @ApiBody({ type: ValidateResultsDto, examples: {
    'Tout valider': { value: {} },
    'Certains résultats': { value: { resultIds: ['REMPLACEZ-par-l-id-du-resultat'] } },
  } })
  validate(@Param('id', ID) id: string, @Body() dto: ValidateResultsDto, @CurrentUser() user: AuthUser) {
    return this.lab.validate(id, dto, user);
  }

  @Post('results/:id/correct')
  @HttpCode(200)
  @Permissions('lab:enter_results')
  @ApiOperation({ summary: 'Corriger un résultat validé (l\'ancien est conservé, le nouveau est à revalider, le médecin est prévenu)' })
  correct(@Param('id', ID) id: string, @Body() dto: CorrectResultDto, @CurrentUser() user: AuthUser) {
    return this.lab.correct(id, dto, user);
  }

  @Patch('requests/:id/cancel')
  @Permissions('lab:read')
  @ApiOperation({ summary: 'Annuler une demande (prescripteur ou laboratoire), tant qu\'aucun résultat n\'est validé' })
  cancel(@Param('id', ID) id: string, @Body() dto: CancelLabRequestDto, @CurrentUser() user: AuthUser) {
    return this.lab.cancel(id, dto, user);
  }

  @Get('patients/:patientId/history')
  @Permissions('lab:read')
  @ApiOperation({ summary: 'Évolution d\'une analyse pour un patient (pour une courbe)' })
  history(@Param('patientId', ID) patientId: string, @Query() q: LabHistoryQueryDto) {
    return this.lab.patientHistory(patientId, q.testCode);
  }
}
