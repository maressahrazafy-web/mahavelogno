import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import { PaginationQueryDto } from '../common/pagination.js';
import type { AuthUser } from '../auth/auth.types.js';
import { PatientsService } from './patients.service.js';
import {
  CreateAllergyDto, CreatePatientDto, CreateVitalsDto, DuplicateCheckDto, MedicalRecordQueryDto,
  SearchPatientsDto, UpdatePatientDto,
} from './dto.js';

@ApiTags('Patients')
@ApiBearerAuth()
@Controller('patients')
export class PatientsController {
  constructor(private readonly patients: PatientsService) {}

  @Get()
  @Permissions('patients:read')
  @ApiOperation({ summary: 'Rechercher des patients (nom, prénom, n° patient, téléphone, CIN)' })
  search(@Query() q: SearchPatientsDto) {
    return this.patients.search(q);
  }

  @Post('duplicates')
  @Permissions('patients:create')
  @ApiOperation({ summary: 'Vérifier les doublons possibles avant une création' })
  duplicates(@Body() dto: DuplicateCheckDto) {
    return this.patients.findDuplicates(dto);
  }

  @Post()
  @Permissions('patients:create')
  @ApiOperation({
    summary: 'Créer un patient (numéro attribué automatiquement, DME créé)',
    description: 'Le patient est toujours créé. Les patients qui lui ressemblent sont renvoyés à titre d\'information dans « possibleDuplicates ».',
  })
  create(@Body() dto: CreatePatientDto, @CurrentUser() user: AuthUser) {
    return this.patients.create(dto, user);
  }

  @Get(':id')
  @Permissions('patients:read')
  @ApiOperation({ summary: 'Fiche administrative du patient (contacts, assurances, consentements)' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.patients.findOne(id);
  }

  @Patch(':id')
  @Permissions('patients:update')
  @ApiOperation({ summary: 'Modifier l\'identité ou les coordonnées du patient' })
  update(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: UpdatePatientDto) {
    return this.patients.update(id, dto);
  }

  @Get(':id/medical-record')
  @Permissions('records:read')
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'accès (ex. « Consultation »), inscrite au journal d\'audit' })
  @ApiOperation({ summary: 'Dossier médical : allergies, antécédents, constantes, consultations, traitements, résultats' })
  medicalRecord(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() q: MedicalRecordQueryDto,
    @Headers('x-access-purpose') purpose?: string,
  ) {
    return this.patients.medicalRecord(id, q, purpose?.slice(0, 200));
  }

  @Get(':id/vitals')
  @Permissions('records:read')
  @ApiOperation({ summary: 'Historique des paramètres vitaux' })
  vitals(@Param('id', new ParseUUIDPipe()) id: string, @Query() q: PaginationQueryDto) {
    return this.patients.listVitals(id, q.page, q.pageSize);
  }

  @Post(':id/vitals')
  @Permissions('vitals:write')
  @ApiOperation({ summary: 'Saisir des paramètres vitaux (IMC calculé automatiquement)' })
  addVitals(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CreateVitalsDto, @CurrentUser() user: AuthUser) {
    return this.patients.addVitals(id, dto, user);
  }

  @Post(':id/allergies')
  @Permissions('records:write')
  @ApiOperation({ summary: 'Ajouter une allergie' })
  addAllergy(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CreateAllergyDto, @CurrentUser() user: AuthUser) {
    return this.patients.addAllergy(id, dto, user);
  }
}