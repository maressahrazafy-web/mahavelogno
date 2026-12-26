import { BadRequestException, Controller, Get, Headers, Param, ParseEnumPipe, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiParam, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ReportsService } from './reports.service.js';
import { ExportService } from './export.service.js';
import { DATASETS, ExportQueryDto, PeriodQueryDto, type Dataset } from './dto.js';

@ApiTags('Tableaux de bord et exports')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService, private readonly exports: ExportService) {}

  @Get('overview')
  @ApiOperation({ summary: 'Synthèse de la direction : KPI de la période comparés à la période précédente (selon vos droits)' })
  overview(@Query() q: PeriodQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.overview(q, user);
  }

  @Get('clinical')
  @Permissions('reports:clinical')
  @ApiOperation({ summary: 'Activité clinique : consultations, médecins, diagnostics, rendez-vous, attente, laboratoire, imagerie, hospitalisation' })
  clinical(@Query() q: PeriodQueryDto) {
    return this.reports.clinical(q);
  }

  @Get('finance')
  @Permissions('reports:finance')
  @ApiOperation({ summary: 'Finances : recettes par jour et par moyen, prestations, assurances à facturer, impayés par ancienneté, caisses' })
  finance(@Query() q: PeriodQueryDto) {
    return this.reports.finance(q);
  }

  @Get('pharmacy')
  @Permissions('reports:pharmacy')
  @ApiOperation({ summary: 'Pharmacie : délivrances, médicaments les plus sortis, mouvements, pertes, valeur du stock, à commander' })
  pharmacy(@Query() q: PeriodQueryDto) {
    return this.reports.pharmacy(q);
  }

  @Get('me')
  @Permissions('reports:own')
  @ApiOperation({ summary: 'Mes statistiques (médecin connecté)' })
  me(@Query() q: PeriodQueryDto, @CurrentUser() user: AuthUser) {
    return this.reports.mine(q, user);
  }

  @Get('export/:dataset')
  @Permissions('reports:export')
  @ApiParam({ name: 'dataset', enum: DATASETS, description: 'dashboard : tableau de bord complet (xlsx, plusieurs feuilles)' })
  @ApiHeader({ name: 'X-Access-Purpose', required: false, description: 'Finalité de l\'export, inscrite au journal d\'audit' })
  @ApiProduces('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/csv')
  @ApiOperation({ summary: 'Télécharger un export Excel (.xlsx) ou CSV de la période' })
  async export(
    @Param('dataset', new ParseEnumPipe(DATASETS, { exceptionFactory: () => new BadRequestException(`Export inconnu : ${DATASETS.join(', ')}`) })) dataset: Dataset,
    @Query() q: ExportQueryDto, @CurrentUser() user: AuthUser, @Res() res: Response, @Headers('x-access-purpose') purpose?: string,
  ) {
    const f = await this.exports.export(dataset, q, user, purpose?.slice(0, 150));
    res.setHeader('Content-Type', f.contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.send(f.body);
  }
}
