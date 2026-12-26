import { Controller, Get, NotFoundException, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { CurrentUser } from '../common/decorators.js';
import { PaginationQueryDto, paginate } from '../common/pagination.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

class MyNotificationsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({ type: Boolean, description: 'Seulement les messages non lus' })
  @IsOptional() @Transform(({ value }) => value === true || value === 'true') @IsBoolean()
  unread?: boolean;
}

/**
 * Messages internes de l'utilisateur connecté (résultat critique, compte rendu
 * disponible…). « Lu » = statut « delivered ».
 */
@ApiTags('Messages internes')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('mine')
  @ApiOperation({ summary: 'Mes messages (alertes de résultats critiques, résultats et comptes rendus disponibles)' })
  async mine(@Query() q: MyNotificationsQueryDto, @CurrentUser() user: AuthUser) {
    const where = { userId: user.id, channel: 'in_app' as const, ...(q.unread ? { status: 'sent' as const } : {}) };
    const [rows, total, unread] = await Promise.all([
      this.prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.notification.count({ where }),
      this.prisma.notification.count({ where: { userId: user.id, channel: 'in_app', status: 'sent' } }),
    ]);
    return {
      unread,
      ...paginate(rows.map((n) => ({
        id: n.id, subject: n.subject, body: n.body, createdAt: n.createdAt, read: n.status === 'delivered',
        isCritical: !!n.subject?.startsWith('RÉSULTAT CRITIQUE'), relatedType: n.relatedType, relatedId: n.relatedId, patientId: n.patientId,
      })), total, q),
    };
  }

  @Patch(':id/read')
  @ApiOperation({ summary: 'Marquer un message comme lu' })
  async read(@Param('id', new ParseUUIDPipe()) id: string, @CurrentUser() user: AuthUser) {
    const n = await this.prisma.notification.findFirst({ where: { id, userId: user.id, channel: 'in_app' } });
    if (!n) throw new NotFoundException('Message introuvable');
    if (n.status !== 'delivered') await this.prisma.notification.update({ where: { id }, data: { status: 'delivered' } });
    return { id, read: true };
  }
}
