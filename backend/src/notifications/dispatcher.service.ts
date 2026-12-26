import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Env } from '../config/env.js';
import { localDate, localDateTime, localTime } from '../common/time.js';
import { PdfService } from '../documents/pdf.service.js';
import { contactAllowed } from './consent.js';
import { normalizeMgMobile } from './phone.js';
import { smsSize, toGsm } from './sms-text.js';
import { emailHtml } from './templates.js';
import { GatewayError } from './gateways/gateway-error.js';
import { SMS_GATEWAY, type SmsGateway } from './gateways/sms.gateway.js';
import { MAIL_GATEWAY, type MailGateway } from './gateways/mail.gateway.js';

const EVERY_MS = 30_000;
const BATCH = 25;
/** Délai avant chaque nouvel essai : 1 min, 5 min, 30 min, 2 h, 4 h. */
const BACKOFF_MIN = [1, 5, 30, 120, 240];
const EMAIL_RE = /^[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+$/;

export interface DispatchSettings {
  quiet: { enabled: boolean; start: string; end: string };
  maxAttempts: number;
  stripAccents: boolean;
  dailyLimit: number;
  unitCost: number;
}

export interface DispatchReport {
  quietHours: boolean;
  claimed: number;
  sent: number;
  retried: number;
  failed: number;
  cancelled: number;
  postponed: number;
  expired: number;
  recovered: number;
  smsSegmentsToday: number;
  smsDailyLimit: number;
}

type Row = Prisma.NotificationGetPayload<{ include: { patient: { include: { patientConsents: true } } } }>;

/**
 * Service d'envoi : toutes les 30 secondes, il prend les messages dont l'heure est
 * venue et les envoie par la passerelle configurée (simulation par défaut).
 *  - chaque message est verrouillé pendant l'envoi : jamais d'envoi en double ;
 *  - échec temporaire : nouvel essai (1 min, 5 min, 30 min, 2 h, 4 h), puis « échec » ;
 *  - heures de silence : aucun message aux patients la nuit ;
 *  - consentement revérifié juste avant l'envoi (il a pu être retiré entre-temps) ;
 *  - plafond journalier de SMS ; message de plus de 24 h de retard : abandonné.
 */
@Injectable()
export class DispatcherService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('Envoi des messages');
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService<Env, true>,
    private readonly pdf: PdfService,
    @Inject(SMS_GATEWAY) readonly sms: SmsGateway,
    @Inject(MAIL_GATEWAY) readonly mail: MailGateway,
  ) {}

  onModuleInit() {
    if (!this.config.get('NOTIFICATIONS_WORKER', { infer: true }) || process.env.NODE_ENV === 'test') {
      this.logger.warn('Service d\'envoi arrêté (NOTIFICATIONS_WORKER=false) : les messages restent en attente');
      return;
    }
    this.logger.log(`Service d'envoi démarré : SMS ${this.sms.name}, e-mail ${this.mail.name}`);
    this.timer = setInterval(() => void this.run().catch((e: Error) => this.logger.error(`Envoi interrompu : ${e.message}`)), EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async settings(): Promise<DispatchSettings> {
    const rows = await this.prisma.setting.findMany({
      where: { key: { in: ['notifications.quiet_hours', 'notifications.max_attempts', 'sms.strip_accents', 'sms.daily_limit', 'sms.unit_cost'] } },
      orderBy: { facilityId: { sort: 'asc', nulls: 'first' } },          // la valeur de l'établissement l'emporte
    });
    const v = Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, unknown>;
    const q = (v['notifications.quiet_hours'] ?? {}) as Partial<DispatchSettings['quiet']>;
    return {
      quiet: { enabled: q.enabled ?? true, start: q.start ?? '20:00', end: q.end ?? '07:00' },
      maxAttempts: Number(v['notifications.max_attempts'] ?? 5),
      stripAccents: v['sms.strip_accents'] !== false,
      dailyLimit: Number(v['sms.daily_limit'] ?? 500),
      unitCost: Number(v['sms.unit_cost'] ?? 80),
    };
  }

  /** Vrai pendant les heures de silence (heure de Madagascar). */
  isQuiet(s: DispatchSettings, at = new Date()): boolean {
    if (!s.quiet.enabled) return false;
    const t = localTime(at);
    return s.quiet.start > s.quiet.end ? t >= s.quiet.start || t < s.quiet.end : t >= s.quiet.start && t < s.quiet.end;
  }

  async smsSegmentsToday(): Promise<number> {
    const since = localDateTime(localDate(), '00:00');
    const r = await this.prisma.notification.aggregate({
      _sum: { segments: true },
      where: { channel: 'sms', sentAt: { gte: since }, status: { in: ['sent', 'delivered'] } },
    });
    return r._sum.segments ?? 0;
  }

  /** Un passage complet. ignoreQuietHours : envoi immédiat demandé par l'administrateur. */
  async run(opts: { ignoreQuietHours?: boolean } = {}): Promise<DispatchReport> {
    const s = await this.settings();
    const report: DispatchReport = {
      quietHours: this.isQuiet(s), claimed: 0, sent: 0, retried: 0, failed: 0, cancelled: 0, postponed: 0, expired: 0, recovered: 0,
      smsSegmentsToday: 0, smsDailyLimit: s.dailyLimit,
    };
    if (this.running) return { ...report, smsSegmentsToday: await this.smsSegmentsToday() };
    this.running = true;
    try {
      // Messages restés « en cours » après un arrêt brutal de l'API
      report.recovered = await this.prisma.$executeRaw`
        UPDATE notifications SET status = 'queued' WHERE status = 'sending' AND last_attempt_at < now() - interval '10 minutes'`;
      // Plus de 24 h de retard : un rappel de rendez-vous passé n'a plus de sens
      report.expired = await this.prisma.$executeRaw`
        UPDATE notifications SET status = 'cancelled', error_message = 'Abandonné : plus de 24 h de retard'
         WHERE status = 'queued' AND channel IN ('sms', 'email') AND scheduled_at < now() - interval '24 hours'`;

      if (report.quietHours && !opts.ignoreQuietHours) {
        report.smsSegmentsToday = await this.smsSegmentsToday();
        return report;
      }
      let budget = s.dailyLimit - (await this.smsSegmentsToday());
      for (let round = 0; round < 8; round++) {
        const channels = budget > 0 ? ['sms', 'email'] : ['email'];
        const ids = await this.prisma.$queryRaw<{ id: string }[]>`
          UPDATE notifications SET status = 'sending', last_attempt_at = now(), attempts = attempts + 1
           WHERE id IN (SELECT id FROM notifications
                         WHERE status = 'queued' AND channel::text IN (${Prisma.join(channels)}) AND scheduled_at <= now()
                         ORDER BY scheduled_at LIMIT ${BATCH} FOR UPDATE SKIP LOCKED)
          RETURNING id`;
        if (!ids.length) break;
        report.claimed += ids.length;
        const rows = await this.prisma.notification.findMany({
          where: { id: { in: ids.map((r) => r.id) } },
          include: { patient: { include: { patientConsents: true } } },
          orderBy: { scheduledAt: 'asc' },
        });
        for (const n of rows) budget -= await this.deliver(n, s, budget, report);
        if (ids.length < BATCH) break;
      }
      report.smsSegmentsToday = await this.smsSegmentsToday();
      if (report.claimed) {
        this.logger.log(`${report.sent} envoyé(s), ${report.retried} à réessayer, ${report.failed} en échec, ${report.cancelled} annulé(s), ${report.postponed} reporté(s)`);
      }
      if (budget <= 0) this.logger.warn(`Plafond journalier de SMS atteint (${s.dailyLimit}) : les SMS restants partiront demain`);
      return report;
    } finally {
      this.running = false;
    }
  }

  /** Envoie un message déjà verrouillé ; renvoie le nombre de SMS consommés. */
  private async deliver(n: Row, s: DispatchSettings, budget: number, report: DispatchReport): Promise<number> {
    const done = (data: Prisma.NotificationUpdateInput) => this.prisma.notification.update({ where: { id: n.id }, data });

    if (n.patient && (n.channel === 'sms' || n.channel === 'email') && !contactAllowed(n.patient.patientConsents, n.channel)) {
      await done({ status: 'cancelled', errorMessage: 'Annulé : le patient a refusé ou retiré son accord pour ce canal' });
      report.cancelled++;
      return 0;
    }
    try {
      if (n.channel === 'sms') {
        const to = normalizeMgMobile(n.recipient);
        if (!to) throw new GatewayError(`Numéro invalide : « ${n.recipient} » n'est pas un mobile malgache`, true);
        const text = s.stripAccents ? toGsm(n.body) : n.body;
        const { segments } = smsSize(text);
        if (segments > budget) {
          await done({ status: 'queued', attempts: { decrement: 1 }, errorMessage: 'Reporté : plafond journalier de SMS atteint' });
          report.postponed++;
          return 0;
        }
        const { providerRef } = await this.sms.send(to, text, n.id);
        await done({ status: 'sent', sentAt: new Date(), providerRef, segments, recipient: to, body: text, errorMessage: null });
        report.sent++;
        return segments;
      }
      if (n.channel === 'email') {
        if (!EMAIL_RE.test(n.recipient)) throw new GatewayError(`Adresse e-mail invalide : « ${n.recipient} »`, true);
        const facility = await this.prisma.facility.findFirst({ where: { isActive: true } });
        const subject = n.subject ?? facility?.name ?? 'Centre Médical';
        const attachments = [];
        const attach = n.templateCode === 'PAYMENT_RECEIPT' && n.relatedType === 'payment' ? 'receipt'
          : n.templateCode === 'PURCHASE_ORDER' && n.relatedType === 'purchase_order' ? 'purchase-order' : null;
        if (attach && n.relatedId) {
          const pdf = await this.pdf.renderForEmail(attach, n.relatedId);
          attachments.push({ filename: pdf.fileName, content: pdf.buf, contentType: 'application/pdf' });
        }
        const { providerRef } = await this.mail.send({
          to: n.recipient, subject, text: n.body, attachments,
          html: emailHtml(subject, n.body, { name: facility?.name ?? 'Centre Médical', address: [facility?.address, facility?.city].filter(Boolean).join(', '), phone: facility?.phone }, !n.patientId),
        });
        await done({ status: 'sent', sentAt: new Date(), providerRef, errorMessage: null });
        report.sent++;
        return 0;
      }
      await done({ status: 'cancelled', errorMessage: `Canal ${n.channel} pas encore disponible` });
      report.cancelled++;
      return 0;
    } catch (e) {
      const err = e instanceof GatewayError ? e : new GatewayError((e as Error).message);
      if (err.permanent || n.attempts >= s.maxAttempts) {
        await done({ status: 'failed', errorMessage: err.permanent ? err.message : `${err.message} (${n.attempts} essais)` });
        report.failed++;
      } else {
        const wait = BACKOFF_MIN[Math.min(n.attempts - 1, BACKOFF_MIN.length - 1)];
        await done({ status: 'queued', scheduledAt: new Date(Date.now() + wait * 60_000), errorMessage: `${err.message} — nouvel essai dans ${wait} min` });
        report.retried++;
      }
      return 0;
    }
  }
}
