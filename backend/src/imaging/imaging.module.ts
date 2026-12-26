import { Module } from '@nestjs/common';
import { ImagingController } from './imaging.controller.js';
import { ImagingService } from './imaging.service.js';

@Module({
  controllers: [ImagingController],
  providers: [ImagingService],
})
export class ImagingModule {}
