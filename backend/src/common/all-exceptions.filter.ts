import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus, Logger } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Prisma } from '../generated/prisma/client.js';
import { RequestContext } from './request-context.js';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  code?: string;
  requestId?: string;
  [k: string]: unknown;
}

/** Messages lisibles pour les règles métier garanties par la base. */
const CONSTRAINT_MESSAGES: Record<string, string> = {
  excl_appt_overlap: 'Ce créneau chevauche un autre rendez-vous du praticien',
  excl_bed_double_booking: 'Ce lit est déjà occupé sur cette période',
  excl_stay_two_beds: 'Ce séjour occupe déjà un lit sur cette période',
  uq_patients_national_id: 'Un autre patient possède déjà ce numéro de CIN',
  uq_queue_patient_active: 'Ce patient a déjà un ticket actif aujourd\'hui',
  uq_stays_one_active: 'Ce patient a déjà un séjour en cours',
  uq_cash_session_open: 'Une session de caisse est déjà ouverte pour ce caissier',
  chk_batch_reserved: 'Stock insuffisant pour ce lot',
  stock_batches_qty_on_hand_check: 'Stock insuffisant pour ce lot',
  chk_inv_overpaid: 'Le montant dépasse le reste à payer',
  chk_vitals_bmi: 'IMC incohérent avec le poids et la taille',
  chk_vitals_bp: 'La tension systolique doit être supérieure à la diastolique',
  chk_patient_contact: 'Indiquez au moins un moyen de contact : téléphone, e-mail ou adresse',
};

/**
 * Transforme toutes les erreurs en réponses JSON homogènes, en français.
 * Les erreurs de la base (contraintes, triggers) deviennent des 400/409
 * compréhensibles ; les erreurs inattendues sont journalisées sans exposer
 * de détail technique au client.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Erreurs');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    const requestId = RequestContext.get()?.requestId;
    const body = this.toBody(exception);
    body.requestId = requestId;

    if (body.statusCode >= 500) {
      this.logger.error(`${req.method} ${req.originalUrl} [${requestId}]`, (exception as Error)?.stack ?? String(exception));
    }
    res.status(body.statusCode).json(body);
  }

  private toBody(e: unknown): ErrorBody {
    if (e instanceof HttpException && e.getStatus() === 429) {
      return { statusCode: 429, error: 'Too Many Requests', code: 'RATE_LIMIT', message: 'Trop de tentatives. Patientez une minute avant de réessayer.' };
    }
    if (e instanceof HttpException) {
      const status = e.getStatus();
      const r = e.getResponse();
      const base: ErrorBody = { statusCode: status, error: HttpStatus[status] ?? 'Error', message: e.message };
      if (typeof r === 'object' && r !== null) {
        const o = r as Record<string, unknown>;
        return { ...base, ...o, statusCode: status, error: base.error, message: (o.message as string | string[]) ?? e.message };
      }
      return { ...base, message: typeof r === 'string' ? r : e.message };
    }

    if (
      e instanceof Prisma.PrismaClientInitializationError ||
      (e instanceof Prisma.PrismaClientKnownRequestError && ['P1001', 'P1002', 'P1017'].includes(e.code)) ||
      /Can't reach database server|ECONNREFUSED/.test((e as Error)?.message ?? '')
    ) {
      return { statusCode: 503, error: 'Service Unavailable', code: 'DATABASE_UNAVAILABLE', message: 'Base de données injoignable : vérifiez que PostgreSQL est démarré.' };
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError) {
      const meta = (e.meta ?? {}) as Record<string, unknown>;
      const cause = ((meta.driverAdapterError as { cause?: Record<string, unknown> } | undefined)?.cause ?? {}) as Record<string, unknown>;
      const constraint = this.constraintName(e.message, meta, cause);
      const known = constraint ? CONSTRAINT_MESSAGES[constraint] : undefined;
      const pgMessage = (cause.originalMessage as string | undefined) ?? '';
      switch (e.code) {
        case 'P2002':
          return { statusCode: 409, error: 'Conflict', code: 'UNIQUE_VIOLATION', message: known ?? 'Cette valeur existe déjà' };
        case 'P2003':
          return { statusCode: 400, error: 'Bad Request', code: 'FOREIGN_KEY', message: 'Référence invalide : l\'élément lié n\'existe pas' };
        case 'P2025':
          return { statusCode: 404, error: 'Not Found', code: 'NOT_FOUND', message: 'Élément introuvable' };
        case 'P2004':
        case 'P2010':
        default: {
          const pgCode = (cause.originalCode as string | undefined) ?? '';
          if (pgCode === '23P01') return { statusCode: 409, error: 'Conflict', code: 'OVERLAP', message: known ?? 'Conflit de période' };
          if (pgCode === '23514') return { statusCode: 400, error: 'Bad Request', code: 'CHECK_VIOLATION', message: known ?? 'Donnée refusée par une règle de gestion' };
          if (pgCode === 'P0001' && pgMessage) return { statusCode: 409, error: 'Conflict', code: 'BUSINESS_RULE', message: pgMessage };
        }
      }
    }

    return { statusCode: 500, error: 'Internal Server Error', message: 'Erreur interne. Communiquez le numéro de requête au support.' };
  }

  private constraintName(message: string, meta: Record<string, unknown>, cause: Record<string, unknown>): string | undefined {
    const c = cause.constraint as { index?: string } | string | undefined;
    if (typeof c === 'string') return c;
    if (c && typeof c === 'object' && c.index) return c.index;
    if (typeof meta.constraint === 'string') return meta.constraint;
    const all = `${message} ${(cause.originalMessage as string | undefined) ?? ''}`;
    return Object.keys(CONSTRAINT_MESSAGES).find((k) => all.includes(k));
  }
}