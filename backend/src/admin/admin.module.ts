import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AdminConfigController, AdminRolesController, AdminUsersController, AuditController } from './admin.controller.js';
import { UsersService } from './users.service.js';
import { AdminConfigService } from './config.service.js';
import { AuditQueryService } from './audit-query.service.js';
import { AuditSealService } from './audit-seal.service.js';

@Module({
  imports: [AuthModule],
  controllers: [AdminUsersController, AdminRolesController, AdminConfigController, AuditController],
  providers: [UsersService, AdminConfigService, AuditQueryService, AuditSealService],
})
export class AdminModule {}
