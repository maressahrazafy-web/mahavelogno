import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, Permissions } from '../common/decorators.js';
import type { AuthUser } from '../auth/auth.types.js';
import { BillingService } from './billing.service.js';
import { PaymentsService } from './payments.service.js';
import {
  CancelInvoiceDto, CloseSessionDto, DiscountDto, CreateInvoiceDto, DailyReportQueryDto, InvoicesQueryDto, OpenSessionDto, PaymentDto, RefundDto, SessionsQueryDto,
} from './dto.js';

const ID = new ParseUUIDPipe();

@ApiTags('Caisse : factures et paiements')
@ApiBearerAuth()
@Controller('billing')
export class BillingController {
  constructor(private readonly billing: BillingService, private readonly payments: PaymentsService) {}

  @Get('patients/:patientId/billable')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Prestations non facturées du patient (consultations, analyses, imagerie, certificats, médicaments)' })
  billable(@Param('patientId', ID) patientId: string) {
    return this.billing.billable(patientId);
  }

  @Get('acts')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Tarif des actes (consultations, soins, certificats…)' })
  acts() {
    return this.billing.acts();
  }

  @Post('invoices')
  @Permissions('billing:create')
  @ApiOperation({ summary: 'Créer et émettre une facture (part assurance calculée, prix figés)' })
  @ApiBody({ type: CreateInvoiceDto, examples: {
    'Tout ce qui reste à facturer': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient' } },
    'Prestations choisies + injection': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', items: [{ sourceType: 'consultation', sourceId: 'REMPLACEZ-par-l-id-renvoye-par-billable' }], extraActs: [{ actCode: 'INJ', quantity: 1 }] } },
    'Avec remise (responsable financier)': { value: { patientId: 'REMPLACEZ-par-l-id-du-patient', discountPct: 50, discountReason: 'Patient indigent, accord de la direction' } },
  } })
  create(@Body() dto: CreateInvoiceDto, @CurrentUser() user: AuthUser) {
    return this.billing.createInvoice(dto, user);
  }

  @Get('invoices')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Factures (filtre « unpaid » : non soldées)' })
  list(@Query() q: InvoicesQueryDto) {
    return this.billing.list(q);
  }

  @Get('invoices/:id')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Détail : lignes, parts assurance / patient, paiements, reste à payer' })
  findOne(@Param('id', ID) id: string) {
    return this.billing.findOne(id);
  }

  @Patch('invoices/:id/discount')
  @Permissions('billing:discount')
  @ApiOperation({ summary: 'Accorder une remise sur une facture pas encore payée (responsable financier)' })
  discount(@Param('id', ID) id: string, @Body() dto: DiscountDto, @CurrentUser() user: AuthUser) {
    return this.billing.applyDiscount(id, dto, user);
  }

  @Patch('invoices/:id/cancel')
  @Permissions('billing:create')
  @ApiOperation({ summary: 'Annuler une facture sans paiement (les prestations redeviennent à facturer)' })
  cancel(@Param('id', ID) id: string, @Body() dto: CancelInvoiceDto, @CurrentUser() user: AuthUser) {
    return this.billing.cancel(id, dto, user);
  }

  @Post('invoices/:id/payments')
  @Permissions('billing:pay')
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Identifiant unique de l\'encaissement (ex. un UUID) : un renvoi ne crée pas de double paiement' })
  @ApiOperation({ summary: 'Encaisser : espèces (monnaie rendue calculée), MVola, Orange Money, Airtel Money, carte, chèque, virement' })
  @ApiBody({ type: PaymentDto, examples: {
    'Espèces': { value: { method: 'cash', amount: 20000, amountTendered: 25000 } },
    'MVola': { value: { method: 'mvola', amount: 20000, payerPhone: '034 12 345 67', providerRef: 'MP261222.1530.A12345' } },
    'Orange Money': { value: { method: 'orange_money', amount: 20000, payerPhone: '032 11 222 33', providerRef: 'CI261222.1531.B67890' } },
    'Airtel Money': { value: { method: 'airtel_money', amount: 20000, payerPhone: '033 44 555 66', providerRef: 'AM2612221532C1122' } },
  } })
  pay(@Param('id', ID) id: string, @Body() dto: PaymentDto, @CurrentUser() user: AuthUser, @Headers('idempotency-key') key?: string) {
    return this.payments.pay(id, dto, key, user);
  }

  @Post('payments/:id/refund')
  @HttpCode(200)
  @Permissions('billing:refund')
  @ApiOperation({ summary: 'Rembourser tout ou partie d\'un paiement (responsable financier)' })
  refund(@Param('id', ID) id: string, @Body() dto: RefundDto, @CurrentUser() user: AuthUser) {
    return this.payments.refund(id, dto, user);
  }

  @Get('reports/daily')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Recettes du jour : par moyen de paiement, par type de prestation, impayés' })
  daily(@Query() q: DailyReportQueryDto) {
    return this.payments.dailyReport(q);
  }
}

@ApiTags('Caisse : sessions')
@ApiBearerAuth()
@Controller('billing/cash-sessions')
export class CashSessionsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('open')
  @Permissions('billing:pay')
  @ApiOperation({ summary: 'Ouvrir ma caisse avec un fond de caisse' })
  open(@Body() dto: OpenSessionDto, @CurrentUser() user: AuthUser) {
    return this.payments.openSession(dto, user);
  }

  @Get('current')
  @Permissions('billing:pay')
  @ApiOperation({ summary: 'Ma caisse ouverte : encaissements par moyen, espèces attendues' })
  current(@CurrentUser() user: AuthUser) {
    return this.payments.currentSession(user);
  }

  @Post(':id/close')
  @HttpCode(200)
  @Permissions('billing:cash_close')
  @ApiOperation({ summary: 'Clôturer ma caisse : espèces comptées comparées aux espèces attendues' })
  close(@Param('id', ID) id: string, @Body() dto: CloseSessionDto, @CurrentUser() user: AuthUser) {
    return this.payments.closeSession(id, dto, user);
  }

  @Patch(':id/validate')
  @Permissions('billing:cash_validate')
  @ApiOperation({ summary: 'Valider une clôture (responsable financier)' })
  validate(@Param('id', ID) id: string, @CurrentUser() user: AuthUser) {
    return this.payments.validateSession(id, user);
  }

  @Get()
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Sessions de caisse' })
  list(@Query() q: SessionsQueryDto) {
    return this.payments.listSessions(q);
  }

  @Get(':id')
  @Permissions('billing:read')
  @ApiOperation({ summary: 'Détail d\'une session' })
  findOne(@Param('id', ID) id: string) {
    return this.payments.session(id);
  }
}
