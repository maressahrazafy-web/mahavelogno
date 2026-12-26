import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { PrescriptionsService } from '../prescriptions/prescriptions.service.js';
import { CreatePrescriptionDto } from '../prescriptions/dto.js';
import { HospitalizationService } from './hospitalization.service.js';
import { NursingService } from './nursing.service.js';
import {
  AdmitDto, BedStatusDto, CancelStayDto, CarePlanItemDto, DischargeDto, GiveDto, MarQueryDto, NoteDto, NotGivenDto, NursingActDto, PrnDto,
  RequestStayDto, RoundsQueryDto, StaysQueryDto, StopCareDto, BedTransferDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Hospitalisation')
@ApiBearerAuth()
@Controller('hospital')
export class HospitalController {
  constructor(
    private readonly hosp: HospitalizationService,
    private readonly nursing: NursingService,
    private readonly prescriptions: PrescriptionsService,
  ) {}

  @Get('beds')
  @Permissions('hospital:read')
  @ApiQuery({ name: 'departmentCode', required: false, example: 'HOSP' })
  @ApiOperation({ summary: 'Plan des lits : chambres, lits, occupants, taux d\'occupation' })
  beds(@CurrentUser() user: AuthUser, @Query('departmentCode') departmentCode?: string) {
    return this.hosp.beds(user, departmentCode?.toUpperCase());
  }

  @Patch('beds/:id/status')
  @Permissions('hospital:read')
  @ApiOperation({ summary: 'État d\'un lit libre : nettoyé (available), en réparation, hors service' })
  bedStatus(@Param('id', ID) id: string, @Body() dto: BedStatusDto, @CurrentUser() user: AuthUser) {
    return this.hosp.setBedStatus(id, dto, user);
  }

  @Post('stays')
  @Permissions('hospital:request')
  @ApiOperation({ summary: 'Demande d\'hospitalisation (médecin)' })
  request(@Body() dto: RequestStayDto, @CurrentUser() user: AuthUser) {
    return this.hosp.request(dto, user);
  }

  @Get('stays')
  @Permissions('hospital:read')
  @ApiOperation({ summary: 'Patients hospitalisés et demandes d\'admission (jour d\'hospitalisation, alertes, retards de prises)' })
  list(@Query() q: StaysQueryDto, @CurrentUser() user: AuthUser) {
    return this.hosp.list(q, user);
  }

  @Get('stays/:id')
  @Permissions('hospital:read')
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'accès, inscrite au journal d\'audit' })
  @ApiOperation({ summary: 'Dossier du séjour : lit, ordonnances, plan de soins, transmissions, constantes, facture en cours' })
  findOne(@Param('id', ID) id: string, @CurrentUser() user: AuthUser, @Headers('x-access-purpose') purpose?: string) {
    return this.hosp.findOne(id, user, purpose?.slice(0, 200));
  }

  @Post('stays/:id/admit')
  @HttpCode(200)
  @Permissions('hospital:admit')
  @ApiOperation({ summary: 'Admettre le patient dans un lit libre (la facture du séjour est ouverte)' })
  admit(@Param('id', ID) id: string, @Body() dto: AdmitDto, @CurrentUser() user: AuthUser) {
    return this.hosp.admit(id, dto, user);
  }

  @Post('stays/:id/transfer')
  @HttpCode(200)
  @Permissions('hospital:transfer')
  @ApiOperation({ summary: 'Changer de lit (l\'ancien passe « à nettoyer »)' })
  transfer(@Param('id', ID) id: string, @Body() dto: BedTransferDto, @CurrentUser() user: AuthUser) {
    return this.hosp.transfer(id, dto, user);
  }

  @Post('stays/:id/discharge')
  @HttpCode(200)
  @Permissions('hospital:discharge')
  @ApiOperation({ summary: 'Sortie : lettre de sortie, lit libéré, soins et prises arrêtés, facture du séjour émise' })
  discharge(@Param('id', ID) id: string, @Body() dto: DischargeDto, @CurrentUser() user: AuthUser) {
    return this.hosp.discharge(id, dto, user);
  }

  @Patch('stays/:id/cancel')
  @Permissions('hospital:read')
  @ApiOperation({ summary: 'Annuler une demande d\'admission (demandeur ou accueil)' })
  cancel(@Param('id', ID) id: string, @Body() dto: CancelStayDto, @CurrentUser() user: AuthUser) {
    return this.hosp.cancel(id, dto, user);
  }

  @Get('stays/:id/bill')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Facture du séjour à jour (provisoire tant que le patient est hospitalisé)' })
  bill(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.hosp.stayBill(id, user);
  }

  @Post('stays/:id/prescriptions')
  @Permissions('prescriptions:create')
  @ApiOperation({ summary: 'Ordonnance hospitalière : crée le plan d\'administration infirmier' })
  @ApiBody({ type: CreatePrescriptionDto, examples: {
    'Paludisme grave': { value: { lines: [
      { drugId: 'REMPLACEZ-par-l-id-de-la-ceftriaxone', dose: '1 g', route: 'iv', frequency: '1 fois par jour', timesPerDay: 1, durationDays: 3, quantity: 3 },
      { drugId: 'REMPLACEZ-par-l-id-du-paracetamol', dose: '1 comprimé', frequency: '3 fois par jour', timesPerDay: 3, durationDays: 3, quantity: 9 },
      { drugId: 'REMPLACEZ-par-l-id-du-paracetamol', dose: '1 comprimé', frequency: 'si fièvre > 38,5 °C', isPrn: true, quantity: 6 },
    ] } },
  } })
  prescribe(@Param('id', ID) id: string, @Body() dto: CreatePrescriptionDto, @CurrentUser() user: AuthUser) {
    let doses = 0;
    return this.prescriptions
      .createForStay(id, dto, user, async (tx, pid) => { doses = await this.nursing.scheduleForPrescription(tx, pid); })
      .then((p) => ({ ...p, scheduledDoses: doses }));
  }

  @Post('stays/:id/care-plan')
  @Permissions('hospital:read')
  @ApiOperation({ summary: 'Ajouter un soin au plan de soins (pansement, glycémie…)' })
  careItem(@Param('id', ID) id: string, @Body() dto: CarePlanItemDto, @CurrentUser() user: AuthUser) {
    return this.nursing.addCareItem(id, dto, user);
  }

  @Post('stays/:id/nursing-acts')
  @Permissions('nursing:write')
  @ApiOperation({ summary: 'Soin réalisé (facturé avec le séjour s\'il correspond à un acte du tarif)' })
  nursingAct(@Param('id', ID) id: string, @Body() dto: NursingActDto, @CurrentUser() user: AuthUser) {
    return this.nursing.addNursingAct(id, dto, user);
  }

  @Get('stays/:id/mar')
  @Permissions('nursing:read')
  @ApiOperation({ summary: 'Plan d\'administration du jour (prises prévues, données, en retard ; médicaments « si besoin »)' })
  mar(@Param('id', ID) id: string, @Query() q: MarQueryDto) {
    return this.nursing.mar(id, q);
  }

  @Post('stays/:id/prn')
  @Permissions('nursing:administer')
  @ApiOperation({ summary: 'Donner un médicament prescrit « si besoin »' })
  prn(@Param('id', ID) id: string, @Body() dto: PrnDto, @CurrentUser() user: AuthUser) {
    return this.nursing.giveAsNeeded(id, dto, user);
  }

  @Post('stays/:id/notes')
  @Permissions('nursing:write')
  @ApiOperation({ summary: 'Transmission, observation, incident ou alerte (alerte et incident : médecin prévenu)' })
  note(@Param('id', ID) id: string, @Body() dto: NoteDto, @CurrentUser() user: AuthUser) {
    return this.nursing.addNote(id, dto, user);
  }

  @Get('alerts')
  @Permissions('hospital:read')
  @ApiQuery({ name: 'mine', required: false, type: Boolean, description: 'Seulement mes patients' })
  @ApiOperation({ summary: 'Signalements infirmiers à prendre en compte' })
  alerts(@CurrentUser() user: AuthUser, @Query('mine') mine?: string) {
    return this.nursing.pendingAlerts(user, mine === 'true');
  }
}

@ApiTags('Soins infirmiers')
@ApiBearerAuth()
@Controller('nursing')
export class NursingController {
  constructor(private readonly nursing: NursingService) {}

  @Get('rounds')
  @Permissions('nursing:read')
  @ApiOperation({ summary: 'Tournée : prises en retard et à venir dans le service' })
  rounds(@Query() q: RoundsQueryDto, @CurrentUser() user: AuthUser) {
    return this.nursing.rounds(q, user);
  }

  @Post('administrations/:id/give')
  @HttpCode(200)
  @Permissions('nursing:administer')
  @ApiOperation({ summary: 'Prise donnée (contrôle bon patient / bon médicament, sortie de stock)' })
  @ApiBody({ type: GiveDto, examples: {
    'Simple': { value: {} },
    'Avec scan du bracelet et de la boîte': { value: { patientBarcode: 'PAT-2026-000136', drugBarcode: 'PARA500' } },
  } })
  give(@Param('id', ID) id: string, @Body() dto: GiveDto, @CurrentUser() user: AuthUser) {
    return this.nursing.give(id, dto, user);
  }

  @Post('administrations/:id/not-given')
  @HttpCode(200)
  @Permissions('nursing:administer')
  @ApiOperation({ summary: 'Prise non donnée : refusée, oubliée, suspendue, médicament indisponible' })
  notGiven(@Param('id', ID) id: string, @Body() dto: NotGivenDto, @CurrentUser() user: AuthUser) {
    return this.nursing.notGiven(id, dto, user);
  }

  @Patch('care-plan/:id/stop')
  @Permissions('hospital:read')
  @ApiOperation({ summary: 'Arrêter un soin du plan' })
  stop(@Param('id', ID) id: string, @Body() dto: StopCareDto, @CurrentUser() user: AuthUser) {
    return this.nursing.stopCareItem(id, dto, user);
  }

  @Patch('notes/:id/acknowledge')
  @Permissions('hospital:discharge')
  @ApiOperation({ summary: 'Le médecin a pris connaissance du signalement' })
  acknowledge(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.nursing.acknowledge(id, user);
  }
}
