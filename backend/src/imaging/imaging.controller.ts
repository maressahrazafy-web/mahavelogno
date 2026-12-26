import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ImagingService } from './imaging.service.js';
import { CancelImagingDto, ImagingQueryDto, ImagingReportDto, PerformImagingDto, ScheduleImagingDto } from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Imagerie')
@ApiBearerAuth()
@Controller('imaging')
export class ImagingController {
  constructor(private readonly imaging: ImagingService) {}

  @Get('requests')
  @Permissions('imaging:read')
  @ApiOperation({ summary: 'Liste de travail de l\'imagerie (urgences d\'abord) ; « scheduledOn » : planning du jour' })
  list(@Query() q: ImagingQueryDto, @CurrentUser() user: AuthUser) {
    return this.imaging.list(q, user);
  }

  @Get('requests/:id')
  @Permissions('imaging:read')
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'accès, inscrite au journal d\'audit' })
  @ApiOperation({ summary: 'Détail de l\'examen et compte rendu (brouillon visible du radiologue seulement)' })
  findOne(@Param('id', ID) id: string, @CurrentUser() user: AuthUser, @Headers('x-access-purpose') purpose?: string) {
    return this.imaging.findOne(id, user, purpose?.slice(0, 200));
  }

  @Patch('requests/:id/schedule')
  @Permissions('imaging:perform')
  @ApiOperation({ summary: 'Planifier ou replanifier (SMS au patient avec les consignes de préparation)' })
  schedule(@Param('id', ID) id: string, @Body() dto: ScheduleImagingDto, @CurrentUser() user: AuthUser) {
    return this.imaging.schedule(id, dto, user);
  }

  @Patch('requests/:id/perform')
  @Permissions('imaging:perform')
  @ApiOperation({ summary: 'Examen réalisé' })
  @ApiBody({ type: PerformImagingDto, examples: { 'Maintenant': { value: {} }, 'Heure précise': { value: { performedAt: '2026-12-22T10:15:00+03:00' } } } })
  perform(@Param('id', ID) id: string, @Body() dto: PerformImagingDto, @CurrentUser() user: AuthUser) {
    return this.imaging.perform(id, dto, user);
  }

  @Put('requests/:id/report')
  @Permissions('imaging:report')
  @ApiOperation({ summary: 'Rédiger le compte rendu (brouillon), puis le rendre définitif avec « final: true »' })
  @ApiBody({ type: ImagingReportDto, examples: {
    'Brouillon': { value: { technique: 'Cliché thoracique de face, debout.', findings: 'Opacité alvéolaire du lobe inférieur droit. Pas d\'épanchement pleural.', conclusion: 'Pneumopathie lobaire inférieure droite.' } },
    'Définitif': { value: { technique: 'Cliché thoracique de face, debout.', findings: 'Opacité alvéolaire du lobe inférieur droit avec bronchogramme aérique. Pas d\'épanchement pleural. Silhouette cardiaque normale.', conclusion: 'Pneumopathie franche lobaire inférieure droite.', final: true } },
  } })
  report(@Param('id', ID) id: string, @Body() dto: ImagingReportDto, @CurrentUser() user: AuthUser) {
    return this.imaging.report(id, dto, user);
  }

  @Patch('requests/:id/cancel')
  @Permissions('imaging:read')
  @ApiOperation({ summary: 'Annuler (prescripteur ou imagerie), tant que l\'examen n\'est pas réalisé' })
  cancel(@Param('id', ID) id: string, @Body() dto: CancelImagingDto, @CurrentUser() user: AuthUser) {
    return this.imaging.cancel(id, dto, user);
  }
}
