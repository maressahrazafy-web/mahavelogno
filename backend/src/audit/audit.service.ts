import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RequestContext } from '../common/request-context.js';
import type { AuditAction } from '../generated/prisma/client.js';

export interface AuditEntry {
  action: AuditAction;
  entity: string;
  entityId?: string | null;
  patientId?: string | null;
  purpose?: string | null;
  userId?: string | null;
  details?: Record<string, unknown>;
}

/**
 * Journal d'audit applicatif. Les MODIFICATIONS sont déjà tracées par les
 * triggers de la base ; ce service trace ce que la base ne voit pas :
 * les CONSULTATIONS de dossiers (avec leur finalité), les connexions,
 * les refus d'accès, les exports.
 */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(entry: AuditEntry): Promise<void> {
    const ctx = RequestContext.get();
    try {
      await this.prisma.auditLog.create({
        data: {
          action: entry.action,
          entity: entry.entity,
          entityId: entry.entityId ?? null,
          patientId: entry.patientId ?? null,
          purpose: entry.purpose ?? null,
          userId: entry.userId ?? ctx?.userId ?? null,
          ip: ctx?.ip ?? null,
          userAgent: ctx?.userAgent ?? null,
          requestId: ctx?.requestId ?? null,
          newValues: (entry.details as object | undefined) ?? undefined,
        },
      });
    } catch (err) {
      // L'audit ne doit jamais faire échouer la requête, mais l'échec est signalé.
      this.logger.error(`Échec d'écriture dans le journal d'audit : ${(err as Error).message}`);
    }
  }
}
