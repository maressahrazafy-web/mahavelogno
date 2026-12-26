import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { UsersService } from './users.service.js';
import { AdminConfigService } from './config.service.js';
import { AuditQueryService } from './audit-query.service.js';
import { AuditSealService } from './audit-seal.service.js';
import { MfaService } from '../auth/mfa/mfa.service.js';
import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';

class MfaResetDto {
  @ApiProperty({ example: 'Téléphone perdu, plus de codes de secours (identité vérifiée en personne)' })
  @IsString() @MinLength(10, { message: 'Précisez le motif (10 caractères minimum)' }) @MaxLength(255)
  reason: string;
}
import {
  ActDto, AddBedDto, AuditExportQueryDto, AuditQueryDto, CatalogPriceDto, CatalogQueryDto, CreateActDto, CreateDrugDto, CreateInsurerDto, CreateRoleDto,
  CreateRoomDto, CreateUserDto, DrugDto, InsurerDto, PeriodDto, ReasonDto, RoomDto, SetPermissionsDto, SetRolesDto, SettingValueDto, UpdateUserDto, UsersQueryDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Administration : comptes')
@ApiBearerAuth()
@Controller('admin/users')
@Permissions('admin:users')
export class AdminUsersController {
  constructor(private readonly users: UsersService, private readonly mfa: MfaService) {}

  @Get()
  @ApiOperation({ summary: 'Comptes du personnel (recherche, rôle, statut)' })
  list(@Query() q: UsersQueryDto) { return this.users.list(q); }

  @Get(':id')
  @ApiOperation({ summary: 'Détail d\'un compte : rôles, fiche, sessions ouvertes, dernières connexions' })
  findOne(@Param('id', ID) id: string) { return this.users.findOne(id); }

  @Post()
  @ApiOperation({ summary: 'Créer un compte (mot de passe provisoire affiché une seule fois)' })
  @ApiBody({ type: CreateUserDto, examples: {
    'Infirmière avec sa fiche': { value: { email: 'infirmiere2@mahavelogno.mg', phone: '+261 34 01 000 99', roles: ['NURSE'], staff: { staffType: 'nurse', lastName: 'RASOAMANANA', firstName: 'Tiana', departmentCode: 'HOSP' } } },
    'Médecin': { value: { email: 'dr.rabe@mahavelogno.mg', roles: ['DOCTOR'], staff: { staffType: 'doctor', title: 'Dr', lastName: 'RABE', firstName: 'Andry', departmentCode: 'MG', specialtyCode: 'MG', licenseNo: 'ONIM-2231' } } },
  } })
  create(@Body() dto: CreateUserDto, @CurrentUser() user: AuthUser) { return this.users.create(dto, user); }

  @Patch(':id')
  @ApiOperation({ summary: 'Modifier l\'e-mail, le téléphone ou la langue' })
  update(@Param('id', ID) id: string, @Body() dto: UpdateUserDto) { return this.users.update(id, dto); }

  @Put(':id/roles')
  @ApiOperation({ summary: 'Remplacer les rôles (les sessions du compte sont fermées)' })
  roles(@Param('id', ID) id: string, @Body() dto: SetRolesDto, @CurrentUser() user: AuthUser) { return this.users.setRoles(id, dto, user); }

  @Post(':id/disable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Désactiver (départ, suspension) : sessions fermées, retiré des agendas' })
  disable(@Param('id', ID) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) { return this.users.disable(id, dto, user); }

  @Post(':id/enable')
  @HttpCode(200)
  @ApiOperation({ summary: 'Réactiver' })
  enable(@Param('id', ID) id: string) { return this.users.enable(id); }

  @Post(':id/unlock')
  @HttpCode(200)
  @ApiOperation({ summary: 'Déverrouiller après trop d\'échecs de connexion' })
  unlock(@Param('id', ID) id: string) { return this.users.unlock(id); }

  @Post(':id/reset-password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Nouveau mot de passe provisoire (affiché une seule fois)' })
  reset(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) { return this.users.resetPassword(id, user); }

  @Post(':id/revoke-sessions')
  @HttpCode(200)
  @ApiOperation({ summary: 'Fermer toutes les sessions (téléphone perdu, poste partagé…)' })
  revoke(@Param('id', ID) id: string) { return this.users.revokeAll(id); }

  @Post(':id/mfa/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Réinitialiser la double authentification (téléphone perdu et plus de codes de secours) ; l\'utilisateur la réactive ensuite' })
  mfaReset(@Param('id', ID) id: string, @Body() dto: MfaResetDto, @CurrentUser() user: AuthUser) { return this.mfa.adminReset(id, user, dto.reason); }
}

@ApiTags('Administration : rôles')
@ApiBearerAuth()
@Controller('admin')
@Permissions('admin:roles')
export class AdminRolesController {
  constructor(private readonly config: AdminConfigService) {}

  @Get('roles')
  @ApiOperation({ summary: 'Rôles, leurs permissions et le nombre de comptes actifs' })
  roles() { return this.config.roles(); }

  @Get('permissions')
  @ApiOperation({ summary: 'Catalogue des permissions par module' })
  permissions() { return this.config.permissions(); }

  @Post('roles')
  @ApiOperation({ summary: 'Créer un rôle personnalisé' })
  create(@Body() dto: CreateRoleDto) { return this.config.createRole(dto); }

  @Put('roles/:code/permissions')
  @ApiOperation({ summary: 'Remplacer les permissions d\'un rôle (les comptes concernés doivent se reconnecter)' })
  setPermissions(@Param('code') code: string, @Body() dto: SetPermissionsDto) { return this.config.setPermissions(code.toUpperCase(), dto); }

  @Delete('roles/:code')
  @ApiOperation({ summary: 'Supprimer un rôle personnalisé non attribué' })
  remove(@Param('code') code: string) { return this.config.deleteRole(code.toUpperCase()); }
}

@ApiTags('Administration : paramétrage')
@ApiBearerAuth()
@Controller('admin')
@Permissions('admin:settings')
export class AdminConfigController {
  constructor(private readonly config: AdminConfigService) {}

  @Get('settings')
  @ApiOperation({ summary: 'Réglages de l\'application (valeur, dernière modification)' })
  settings() { return this.config.settings(); }

  @Put('settings/:key')
  @ApiOperation({ summary: 'Modifier un réglage (valeur contrôlée selon le réglage)' })
  @ApiBody({ type: SettingValueDto, examples: {
    'Oui / non': { value: { value: false } },
    'Nombre': { value: { value: 48 } },
    'Heures des prises': { value: { value: { 1: ['09:00'], 2: ['08:00', '20:00'], 3: ['07:00', '13:00', '19:00'], 4: ['06:00', '12:00', '18:00', '00:00'] } } },
  } })
  setSetting(@Param('key') key: string, @Body() dto: SettingValueDto, @CurrentUser() user: AuthUser) { return this.config.setSetting(key, dto.value, user); }

  @Get('acts')
  @ApiOperation({ summary: 'Tarif des actes' })
  acts(@Query() q: CatalogQueryDto) { return this.config.acts(q); }

  @Post('acts')
  @ApiOperation({ summary: 'Nouvel acte' })
  createAct(@Body() dto: CreateActDto) { return this.config.createAct(dto); }

  @Patch('acts/:code')
  @ApiOperation({ summary: 'Modifier un acte (prix, libellé, désactivation) ; les factures émises gardent leur prix' })
  updateAct(@Param('code') code: string, @Body() dto: ActDto) { return this.config.updateAct(code.toUpperCase(), dto); }

  @Get('drugs')
  @ApiOperation({ summary: 'Médicaments' })
  drugs(@Query() q: CatalogQueryDto) { return this.config.drugs(q); }

  @Post('drugs')
  @ApiOperation({ summary: 'Nouveau médicament' })
  createDrug(@Body() dto: CreateDrugDto) { return this.config.createDrug(dto); }

  @Patch('drugs/:code')
  @ApiOperation({ summary: 'Modifier un médicament (prix, seuil, ordonnance obligatoire…)' })
  updateDrug(@Param('code') code: string, @Body() dto: DrugDto) { return this.config.updateDrug(code.toUpperCase(), dto); }

  @Get('insurers')
  @ApiOperation({ summary: 'Assurances, mutuelles, employeurs' })
  insurers(@Query() q: CatalogQueryDto) { return this.config.insurers(q); }

  @Post('insurers')
  @ApiOperation({ summary: 'Nouvelle assurance' })
  createInsurer(@Body() dto: CreateInsurerDto) { return this.config.createInsurer(dto); }

  @Patch('insurers/:code')
  @ApiOperation({ summary: 'Modifier une assurance' })
  updateInsurer(@Param('code') code: string, @Body() dto: InsurerDto) { return this.config.updateInsurer(code.toUpperCase(), dto); }

  @Get('rooms')
  @ApiOperation({ summary: 'Chambres et lits' })
  rooms() { return this.config.rooms(); }

  @Post('rooms')
  @ApiOperation({ summary: 'Nouvelle chambre avec ses lits' })
  createRoom(@Body() dto: CreateRoomDto, @CurrentUser() user: AuthUser) { return this.config.createRoom(dto, user); }

  @Patch('rooms/:id')
  @ApiOperation({ summary: 'Modifier une chambre (type, tarif journalier, service, fermeture)' })
  updateRoom(@Param('id', ID) id: string, @Body() dto: RoomDto, @CurrentUser() user: AuthUser) { return this.config.updateRoom(id, dto, user); }

  @Post('rooms/:id/beds')
  @ApiOperation({ summary: 'Ajouter un lit à une chambre' })
  addBed(@Param('id', ID) id: string, @Body() dto: AddBedDto, @CurrentUser() user: AuthUser) { return this.config.addBed(id, dto, user); }

  @Get('lab-tests')
  @ApiOperation({ summary: 'Analyses : prix et délais de rendu' })
  labTests() { return this.config.labTests(); }

  @Patch('lab-tests/:code')
  @ApiOperation({ summary: 'Modifier le prix ou le délai d\'une analyse' })
  updateLabTest(@Param('code') code: string, @Body() dto: CatalogPriceDto) { return this.config.updateLabTest(code.toUpperCase(), dto); }

  @Get('imaging-exams')
  @ApiOperation({ summary: 'Examens d\'imagerie : prix et consignes' })
  imaging() { return this.config.imagingExams(); }

  @Patch('imaging-exams/:code')
  @ApiOperation({ summary: 'Modifier le prix ou les consignes d\'un examen' })
  updateImaging(@Param('code') code: string, @Body() dto: CatalogPriceDto) { return this.config.updateImagingExam(code.toUpperCase(), dto); }
}

@ApiTags('Journal d\'audit')
@ApiBearerAuth()
@Controller('audit')
@Permissions('audit:read')
export class AuditController {
  constructor(private readonly audit: AuditQueryService, private readonly seals: AuditSealService) {}

  @Get('seals')
  @ApiOperation({ summary: 'Sceaux du journal (empreintes SHA-256 chaînées) et traces pas encore scellées' })
  sealList() { return this.seals.list(); }

  @Post('seals')
  @HttpCode(200)
  @ApiOperation({ summary: 'Sceller tout de suite les nouvelles traces (automatique toutes les 10 minutes)' })
  sealNow() { return this.seals.sealNow(); }

  @Get('verify')
  @ApiOperation({ summary: 'Vérifier que le journal n\'a pas été altéré (recalcul de tous les sceaux)' })
  verify() { return this.seals.verify(); }

  @Get('logs')
  @ApiOperation({ summary: 'Rechercher dans le journal (période, utilisateur, patient, action, objet) ; par défaut 7 derniers jours' })
  list(@Query() q: AuditQueryDto) { return this.audit.list(q); }

  @Get('logs/export')
  @ApiProduces('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')
  @ApiOperation({ summary: 'Exporter la recherche (Excel ou CSV)' })
  async export(@Query() q: AuditExportQueryDto, @Res() res: Response) {
    const f = await this.audit.export(q);
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.send(f.body);
  }

  @Get('logs/:id')
  @ApiOperation({ summary: 'Détail d\'une trace : anciennes et nouvelles valeurs' })
  findOne(@Param('id') id: string) { return this.audit.findOne(id); }

  @Get('patients/:patientId')
  @ApiOperation({ summary: 'Qui a consulté ou modifié le dossier d\'un patient, et pourquoi (90 derniers jours par défaut)' })
  patient(@Param('patientId', ID) patientId: string, @Query() q: PeriodDto) { return this.audit.patientAccess(patientId, q); }

  @Get('users/:userId')
  @ApiOperation({ summary: 'Activité d\'un compte (30 derniers jours par défaut)' })
  user(@Param('userId', ID) userId: string, @Query() q: PeriodDto) { return this.audit.userActivity(userId, q); }

  @Get('security')
  @ApiOperation({ summary: 'Sécurité : échecs de connexion, accès refusés, comptes verrouillés, exports' })
  security(@Query() q: PeriodDto) { return this.audit.security(q); }
}
