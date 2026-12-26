import { Module } from '@nestjs/common';
import { BillingModule } from '../billing/billing.module.js';
import { PrescriptionsModule } from '../prescriptions/prescriptions.module.js';
import { HospitalController, NursingController } from './hospitalization.controller.js';
import { HospitalizationService } from './hospitalization.service.js';
import { NursingService } from './nursing.service.js';
import { StayBillService } from './stay-bill.service.js';

@Module({
  imports: [BillingModule, PrescriptionsModule],
  controllers: [HospitalController, NursingController],
  providers: [HospitalizationService, NursingService, StayBillService],
})
export class HospitalizationModule {}
