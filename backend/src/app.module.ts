import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { validateEnv } from './config/env.js';
import { RequestContextMiddleware } from './common/request-context.js';
import { AllExceptionsFilter } from './common/all-exceptions.filter.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuditModule } from './audit/audit.module.js';
import { AuthModule } from './auth/auth.module.js';
import { PatientsModule } from './patients/patients.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { PractitionersModule } from './practitioners/practitioners.module.js';
import { QueueModule } from './queue/queue.module.js';
import { AppointmentsModule } from './appointments/appointments.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { PrescriptionsModule } from './prescriptions/prescriptions.module.js';
import { ConsultationsModule } from './consultations/consultations.module.js';
import { LaboratoryModule } from './laboratory/laboratory.module.js';
import { ImagingModule } from './imaging/imaging.module.js';
import { PharmacyModule } from './pharmacy/pharmacy.module.js';
import { BillingModule } from './billing/billing.module.js';
import { HospitalizationModule } from './hospitalization/hospitalization.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { AdminModule } from './admin/admin.module.js';
import { DocumentsModule } from './documents/documents.module.js';
import { SearchModule } from './search/search.module.js';
import { ProcurementModule } from './procurement/procurement.module.js';
import { HealthController } from './health.controller.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv, cache: true }),
    // Limite globale : 300 requêtes par minute et par IP (plus stricte sur /auth/login)
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 300 }]),
    PrismaModule,
    AuditModule,
    AuthModule,
    NotificationsModule,
    PatientsModule,
    PractitionersModule,
    QueueModule,
    AppointmentsModule,
    CatalogModule,
    PrescriptionsModule,
    ConsultationsModule,
    LaboratoryModule,
    ImagingModule,
    PharmacyModule,
    BillingModule,
    HospitalizationModule,
    ReportsModule,
    AdminModule,
    DocumentsModule,
    SearchModule,
    ProcurementModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
