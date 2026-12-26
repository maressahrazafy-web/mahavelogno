import { Module } from '@nestjs/common';
import { PrescriptionsModule } from '../prescriptions/prescriptions.module.js';
import { BillingModule } from '../billing/billing.module.js';
import { DispensationsController, StockController } from './pharmacy.controller.js';
import { DispensationsService } from './dispensations.service.js';
import { StockService } from './stock.service.js';

@Module({
  imports: [PrescriptionsModule, BillingModule],
  controllers: [DispensationsController, StockController],
  providers: [DispensationsService, StockService],
})
export class PharmacyModule {}
