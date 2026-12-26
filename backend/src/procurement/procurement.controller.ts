import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser, Permissions } from '../common/decorators.js';
import { PaginationQueryDto } from '../common/pagination.js';
import type { AuthUser } from '../auth/auth.types.js';
import { OrdersService } from './orders.service.js';
import { InventoriesService } from './inventories.service.js';
import { SuppliersService } from './suppliers.service.js';
import {
  CountsDto, CreateOrderDto, OrdersQueryDto, ReasonDto, ReceiveOrderDto, SendOrderDto, SheetQueryDto, StartInventoryDto, SuggestionsQueryDto,
  SupplierDto, UpdateOrderDto, UpdateSupplierDto, ValidateInventoryDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

class SuppliersQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Inclure les fournisseurs archivés' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  all?: boolean;
}

@ApiTags('Approvisionnement')
@ApiBearerAuth()
@Controller('procurement')
export class ProcurementController {
  constructor(
    private readonly orders: OrdersService,
    private readonly inventories: InventoriesService,
    private readonly suppliers: SuppliersService,
  ) {}

  // ---------------- Fournisseurs ----------------

  @Get('suppliers')
  @ApiOperation({ summary: 'Fournisseurs : coordonnées, délai habituel, commandes, délai de livraison constaté' })
  supplierList(@Query() q: SuppliersQueryDto, @CurrentUser() user: AuthUser) { return this.suppliers.list(user, q.all); }

  @Post('suppliers')
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Nouveau fournisseur' })
  supplierCreate(@Body() dto: SupplierDto) { return this.suppliers.create(dto); }

  @Patch('suppliers/:id')
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Modifier ou archiver un fournisseur' })
  supplierUpdate(@Param('id', ID) id: string, @Body() dto: UpdateSupplierDto) { return this.suppliers.update(id, dto); }

  // ---------------- Commandes ----------------

  @Get('suggestions')
  @ApiOperation({ summary: 'À commander : ruptures, stock épuisé avant la livraison, sous le point de commande (consommation des 90 derniers jours)' })
  suggestions(@Query() q: SuggestionsQueryDto, @CurrentUser() user: AuthUser) { return this.orders.suggestions(user, q.supplierId); }

  @Get('orders')
  @ApiOperation({ summary: 'Commandes fournisseurs (filtres : statut, ouvertes, en retard, fournisseur, numéro)' })
  orderList(@Query() q: OrdersQueryDto, @CurrentUser() user: AuthUser) { return this.orders.list(q, user); }

  @Post('orders')
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Préparer une commande (brouillon) : lignes choisies, ou reprise des propositions' })
  @ApiBody({ type: CreateOrderDto, examples: {
    'Depuis les propositions': { value: { supplierId: 'REMPLACEZ-par-l-id-du-fournisseur', fromSuggestions: true } },
    'Lignes choisies': { value: { supplierId: 'REMPLACEZ-par-l-id-du-fournisseur', lines: [{ drugId: 'REMPLACEZ-par-l-id-du-medicament', quantity: 1000 }], notes: 'Réassort mensuel' } },
  } })
  orderCreate(@Body() dto: CreateOrderDto, @CurrentUser() user: AuthUser) { return this.orders.create(dto, user); }

  @Get('orders/:id')
  @ApiOperation({ summary: 'Détail : lignes, reste à recevoir, livraisons reçues, validation, actions possibles' })
  orderOne(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) { return this.orders.findOne(id, user); }

  @Patch('orders/:id')
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Modifier un brouillon (une modification des lignes annule la validation)' })
  orderUpdate(@Param('id', ID) id: string, @Body() dto: UpdateOrderDto, @CurrentUser() user: AuthUser) { return this.orders.update(id, dto, user); }

  @Post('orders/:id/approve')
  @HttpCode(200)
  @Permissions('procurement:approve')
  @ApiOperation({ summary: 'Valider la commande (responsable financier ; obligatoire au-dessus du seuil)' })
  orderApprove(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) { return this.orders.approve(id, user); }

  @Post('orders/:id/send')
  @HttpCode(200)
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Envoyer au fournisseur (option : bon de commande PDF par e-mail)' })
  orderSend(@Param('id', ID) id: string, @Body() dto: SendOrderDto, @CurrentUser() user: AuthUser) { return this.orders.send(id, dto, user); }

  @Post('orders/:id/receive')
  @HttpCode(200)
  @Permissions('pharmacy:stock_manage')
  @ApiOperation({ summary: 'Réceptionner une livraison (complète ou partielle) : lots et entrées de stock' })
  orderReceive(@Param('id', ID) id: string, @Body() dto: ReceiveOrderDto, @CurrentUser() user: AuthUser) { return this.orders.receive(id, dto, user); }

  @Post('orders/:id/close')
  @HttpCode(200)
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Clôturer une commande reçue en partie (le reste ne sera pas livré)' })
  orderClose(@Param('id', ID) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) { return this.orders.close(id, dto.reason, user); }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @Permissions('pharmacy:order')
  @ApiOperation({ summary: 'Annuler une commande non livrée' })
  orderCancel(@Param('id', ID) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) { return this.orders.cancel(id, dto.reason, user); }

  // ---------------- Inventaires ----------------

  @Get('inventories')
  @ApiOperation({ summary: 'Inventaires (en cours, validés, annulés)' })
  inventoryList(@Query() q: PaginationQueryDto, @CurrentUser() user: AuthUser) { return this.inventories.list(q, user); }

  @Post('inventories')
  @Permissions('pharmacy:inventory')
  @ApiOperation({ summary: 'Ouvrir un inventaire : tout le stock, ou quelques médicaments' })
  inventoryStart(@Body() dto: StartInventoryDto, @CurrentUser() user: AuthUser) { return this.inventories.start(dto, user); }

  @Get('inventories/:id')
  @ApiOperation({ summary: 'Avancement, écarts (quantité et valeur), validation nécessaire' })
  inventoryOne(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) { return this.inventories.findOne(id, user); }

  @Put('inventories/:id/counts')
  @Permissions('pharmacy:inventory')
  @ApiOperation({ summary: 'Saisir des quantités comptées (en plusieurs fois, à plusieurs)' })
  inventoryCount(@Param('id', ID) id: string, @Body() dto: CountsDto, @CurrentUser() user: AuthUser) { return this.inventories.count(id, dto, user); }

  @Post('inventories/:id/validate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Valider : chaque écart devient un mouvement de stock expliqué (pharmacien ; responsable financier au-delà du seuil)' })
  inventoryValidate(@Param('id', ID) id: string, @Body() dto: ValidateInventoryDto, @CurrentUser() user: AuthUser) { return this.inventories.validate(id, dto, user); }

  @Post('inventories/:id/cancel')
  @HttpCode(200)
  @Permissions('pharmacy:inventory')
  @ApiOperation({ summary: 'Annuler un inventaire en cours (aucun mouvement de stock)' })
  inventoryCancel(@Param('id', ID) id: string, @Body() dto: ReasonDto, @CurrentUser() user: AuthUser) { return this.inventories.cancel(id, dto.reason, user); }

  @Get('inventories/:id/sheet')
  @Permissions('pharmacy:inventory')
  @ApiOperation({ summary: 'Feuille de comptage Excel à imprimer (sans les quantités attendues par défaut)' })
  async inventorySheet(@Param('id', ID) id: string, @Query() q: SheetQueryDto, @CurrentUser() user: AuthUser, @Res() res: Response) {
    const f = await this.inventories.sheet(id, q.blind !== false, user);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${f.filename}"`);
    res.send(f.body);
  }
}
