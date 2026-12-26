import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { PrescriptionsService } from './prescriptions.service.js';
import { CancelPrescriptionDto, CheckPrescriptionDto } from './dto.js';

@ApiTags('Ordonnances')
@ApiBearerAuth()
@Controller('prescriptions')
export class PrescriptionsController {
  constructor(private readonly prescriptions: PrescriptionsService) {}

  @Post('check')
  @HttpCode(200)
  @Permissions('prescriptions:create')
  @ApiOperation({ summary: 'Vérifier des médicaments avant de prescrire : allergies, interactions, doublons, stock' })
  check(@Body() dto: CheckPrescriptionDto) {
    return this.prescriptions.check(dto);
  }

  @Get(':id')
  @Permissions('consultations:read')
  @ApiOperation({ summary: 'Détail d\'une ordonnance' })
  findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.prescriptions.findOne(id);
  }

  @Patch(':id/cancel')
  @Permissions('prescriptions:create')
  @ApiOperation({ summary: 'Annuler une ordonnance non encore délivrée (prescripteur uniquement)' })
  cancel(@Param('id', new ParseUUIDPipe()) id: string, @Body() dto: CancelPrescriptionDto, @CurrentUser() user: AuthUser) {
    return this.prescriptions.cancel(id, dto.reason, user);
  }
}
