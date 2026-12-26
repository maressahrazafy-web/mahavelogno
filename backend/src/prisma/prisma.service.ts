import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.js';
import { RequestContext } from '../common/request-context.js';
import type { Env } from '../config/env.js';

/** Client de transaction Prisma (paramètre reçu par withAudit). */
export type Tx = Parameters<Parameters<PrismaClient['$transaction']>[0]>[0];

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleDestroy {
  constructor(config: ConfigService<Env, true>) {
    super({ adapter: new PrismaPg({ connectionString: config.get('DATABASE_URL') }) });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Exécute des écritures dans une transaction en indiquant à PostgreSQL
   * QUI agit (utilisateur, IP, requête). Les triggers d'audit de la base
   * enregistrent alors automatiquement l'auteur de chaque modification.
   *
   * Toute écriture sur une donnée sensible doit passer par cette méthode.
   */
  async withAudit<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const ctx = RequestContext.get();
    return this.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT set_config('app.user_id',    ${ctx?.userId ?? ''},    true),
               set_config('app.ip',         ${ctx?.ip ?? ''},        true),
               set_config('app.request_id', ${ctx?.requestId ?? ''}, true)`;
      return fn(tx);
    });
  }
}
