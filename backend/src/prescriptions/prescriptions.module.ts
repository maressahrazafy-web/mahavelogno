import { Module } from '@nestjs/common';
import { PrescriptionsController } from './prescriptions.controller.js';
import { PrescriptionsService } from './prescriptions.service.js';
import { PrescriptionSafetyService } from './prescription-safety.service.js';

@Module({
  controllers: [PrescriptionsController],
  providers: [PrescriptionsService, PrescriptionSafetyService],
  exports: [PrescriptionsService, PrescriptionSafetyService],
})
export class PrescriptionsModule {}
