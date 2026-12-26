import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { DispensationsService } from './dispensations.service.js';
import { StockService } from './stock.service.js';
import {
  AdjustBatchDto, CancelDispensationDto, DispensationsQueryDto, PharmacyPrescriptionsQueryDto, PrepareDispensationDto, QuarantineDto,
  ReceiptDto, ReturnDto, StockQueryDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Pharmacie : délivrance')
@ApiBearerAuth()
@Controller('pharmacy')
export class DispensationsController {
  constructor(private readonly disp: DispensationsService) {}

  @Get('prescriptions')
  @Permissions('pharmacy:dispense')
  @ApiOperation({ summary: 'Ordonnances à servir (valides, pas encore entièrement servies)' })
  prescriptions(@Query() q: PharmacyPrescriptionsQueryDto, @CurrentUser() user: AuthUser) {
    return this.disp.listPrescriptions(q, user);
  }

  @Get('prescriptions/:id')
  @Permissions('pharmacy:dispense')
  @ApiOperation({ summary: 'Ordonnance : reste à servir, stock, lots proposés (premier périmé, premier sorti), substituts' })
  prescription(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.disp.prescriptionDetail(id, user);
  }

  @Post('dispensations')
  @Permissions('pharmacy:dispense')
  @ApiOperation({ summary: 'Préparer une délivrance (stock mis de côté), ou délivrer tout de suite (deliverNow)' })
  @ApiBody({ type: PrepareDispensationDto, examples: {
    'Ordonnance : tout ce qui reste': { value: { prescriptionId: 'REMPLACEZ-par-l-id-de-l-ordonnance' } },
    'Ordonnance : délivrer tout de suite': { value: { prescriptionId: 'REMPLACEZ-par-l-id-de-l-ordonnance', deliverNow: true } },
    'Ordonnance : quantités choisies': { value: { prescriptionId: 'REMPLACEZ-par-l-id-de-l-ordonnance', lines: [{ prescriptionLineId: 'REMPLACEZ-par-l-id-de-la-ligne', quantity: 10 }] } },
    'Vente libre au comptoir': { value: { lines: [{ drugId: 'REMPLACEZ-par-l-id-du-paracetamol', quantity: 8 }], deliverNow: true, notes: 'Conseil : 2 comprimés, 3 fois par jour au maximum' } },
  } })
  prepare(@Body() dto: PrepareDispensationDto, @CurrentUser() user: AuthUser) {
    return this.disp.prepare(dto, user);
  }

  @Get('dispensations')
  @Permissions('pharmacy:read')
  @ApiOperation({ summary: 'Historique des délivrances' })
  list(@Query() q: DispensationsQueryDto) {
    return this.disp.list(q);
  }

  @Get('dispensations/:id')
  @Permissions('pharmacy:read')
  @ApiOperation({ summary: 'Détail : lots, posologie, étiquettes, montant' })
  findOne(@Param('id', ID) id: string) {
    return this.disp.findOne(id);
  }

  @Post('dispensations/:id/deliver')
  @HttpCode(200)
  @Permissions('pharmacy:dispense')
  @ApiOperation({ summary: 'Remise au patient : sortie de stock par lot, ordonnance mise à jour' })
  deliver(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.disp.deliver(id, user);
  }

  @Patch('dispensations/:id/cancel')
  @Permissions('pharmacy:dispense')
  @ApiOperation({ summary: 'Annuler une délivrance préparée (le stock mis de côté est libéré)' })
  cancel(@Param('id', ID) id: string, @Body() dto: CancelDispensationDto, @CurrentUser() user: AuthUser) {
    return this.disp.cancel(id, dto, user);
  }

  @Post('dispensations/:id/returns')
  @HttpCode(200)
  @Permissions('pharmacy:dispense')
  @ApiOperation({ summary: 'Retour de médicaments par le patient (remis en stock dans leur lot)' })
  returns(@Param('id', ID) id: string, @Body() dto: ReturnDto, @CurrentUser() user: AuthUser) {
    return this.disp.returnItems(id, dto, user);
  }
}

@ApiTags('Pharmacie : stock')
@ApiBearerAuth()
@Controller('pharmacy')
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Get('stock')
  @Permissions('pharmacy:read')
  @ApiOperation({ summary: 'État du stock par médicament (disponible = en stock − mis de côté, hors lots périmés ou bloqués)' })
  overview(@Query() q: StockQueryDto, @CurrentUser() user: AuthUser) {
    return this.stock.overview(q, user);
  }

  @Get('stock/alerts')
  @Permissions('pharmacy:read')
  @ApiOperation({ summary: 'Alertes : rupture, sous le seuil, lots périmés ou qui expirent dans 90 jours' })
  alerts(@CurrentUser() user: AuthUser) {
    return this.stock.alerts(user);
  }

  @Get('drugs/:id/batches')
  @Permissions('pharmacy:read')
  @ApiOperation({ summary: 'Lots d\'un médicament (ordre de sortie) et derniers mouvements' })
  batches(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.stock.drugBatches(id, user);
  }

  @Get('suppliers')
  @Permissions('pharmacy:read')
  @ApiOperation({ summary: 'Fournisseurs' })
  suppliers() {
    return this.stock.suppliers();
  }

  @Post('receipts')
  @Permissions('pharmacy:stock_manage')
  @ApiOperation({ summary: 'Réception d\'une livraison (création ou complément de lots)' })
  receipt(@Body() dto: ReceiptDto, @CurrentUser() user: AuthUser) {
    return this.stock.receipt(dto, user);
  }

  @Post('batches/:id/adjust')
  @HttpCode(200)
  @Permissions('pharmacy:stock_manage')
  @ApiOperation({ summary: 'Perte, destruction de périmés, retour fournisseur ou écart d\'inventaire sur un lot' })
  @ApiBody({ type: AdjustBatchDto, examples: {
    'Casse': { value: { type: 'loss', quantity: -2, reason: 'Flacons cassés lors du rangement' } },
    'Destruction de périmés': { value: { type: 'expired_destruction', quantity: -80, reason: 'Destruction des périmés, PV n° 12/2026' } },
    'Écart d\'inventaire': { value: { type: 'inventory_adjustment', quantity: 3, reason: 'Comptage du 31/12/2026' } },
  } })
  adjust(@Param('id', ID) id: string, @Body() dto: AdjustBatchDto, @CurrentUser() user: AuthUser) {
    return this.stock.adjust(id, dto, user);
  }

  @Patch('batches/:id/quarantine')
  @Permissions('pharmacy:stock_manage')
  @ApiOperation({ summary: 'Bloquer ou débloquer un lot (rappel du fabricant, doute qualité)' })
  quarantine(@Param('id', ID) id: string, @Body() dto: QuarantineDto, @CurrentUser() user: AuthUser) {
    return this.stock.quarantine(id, dto, user);
  }
}
