import { Module } from '@nestjs/common';
import { PractitionersModule } from '../practitioners/practitioners.module.js';
import { QueueModule } from '../queue/queue.module.js';
import { AppointmentsController } from './appointments.controller.js';
import { AppointmentsService } from './appointments.service.js';

@Module({
  imports: [PractitionersModule, QueueModule],
  controllers: [AppointmentsController],
  providers: [AppointmentsService],
})
export class AppointmentsModule {}
