import { Module } from '@nestjs/common';
import { BillingController, CashSessionsController } from './billing.controller.js';
import { BillingService } from './billing.service.js';
import { InvoiceBuilder } from './invoice-builder.service.js';
import { PaymentsService } from './payments.service.js';

@Module({
  controllers: [BillingController, CashSessionsController],
  providers: [BillingService, PaymentsService, InvoiceBuilder],
  exports: [InvoiceBuilder, BillingService],
})
export class BillingModule {}
