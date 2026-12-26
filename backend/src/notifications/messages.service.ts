import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import { addDays, localDate, localDateTime } from '../common/time.js';
import { paginate } from '../common/pagination.js';
import type { AuthUser } from '../auth/auth.types.js';
import { DispatcherService } from './dispatcher.service.js';
import { formatMgMobile, mgOperator, normalizeMgMobile } from './phone.js';
import { smsSize, toGsm } from './sms-text.js';
import { SAMPLE_VARS, TEMPLATE_VARS, emailHtml, fill, usedVars } from './templates.js';
import { consentLabel } from './consent.js';
import { CHANNEL_FR, STATUS_FR, type DeliveryReceiptDto, type MessagesQueryDto, type PreviewTemplateDto, type TemplateParamsDto, type TestMessageDto, type UpdateTemplateDto } from './dto.js';

const TEMPLATE_FR: Record<string, string> = {
  APPT_CONFIRMATION: 'Confirmation de rendez-vous', APPT_REMINDER_24H: 'Rappel de rendez-vous (24 h avant)', IMG_APPOINTMENT: 'Rendez-vous d\'imagerie',
  IMG_RESULT_READY: 'Compte rendu d\'imagerie disponible', LAB_RESULT_READY: 'Résultats d\'analyses disponibles', PAYMENT_RECEIPT: 'Reçu de paiement', TEST: 'Message de test',
};

/** Supervision des SMS et e-mails : liste, détail, relance, statistiques, modèles, accusés de réception. */
@Injectable()
export class MessagesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly dispatcher: DispatcherService,
  ) {}

  async list(q: MessagesQueryDto) {
    const where: Prisma.NotificationWhereInput = {
      channel: q.channel ? q.channel : { in: ['sms', 'email'] },
      ...(q.status ? { status: q.status } : {}),
      ...(q.patientId ? { patientId: q.patientId } : {}),
      ...(q.q ? { recipient: { contains: normalizeMgMobile(q.q)?.slice(4) ?? q.q.replace(/\s/g, ''), mode: 'insensitive' } } : {}),
      ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: localDateTime(q.from, '00:00') } : {}), ...(q.to ? { lt: localDateTime(addDays(q.to, 1), '00:00') } : {}) } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.notification.findMany({ where, include: { patient: true }, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.notification.count({ where }),
    ]);
    return paginate(rows.map((n) => this.summary(n)), total, q);
  }

  async findOne(id: string) {
    const n = await this.prisma.notification.findFirst({
      where: { id, channel: { in: ['sms', 'email'] } },
      include: { patient: { include: { patientConsents: { orderBy: { collectedAt: 'desc' } } } } },
    });
    if (!n) throw new NotFoundException('Message introuvable');
    await this.audit.log({ action: 'read', entity: 'notifications', entityId: id, patientId: n.patientId ?? undefined, purpose: 'Supervision des messages' });
    const size = n.channel === 'sms' ? smsSize(n.body) : null;
    return {
      ...this.summary(n),
      body: n.body,
      subject: n.subject,
      sms: size ? { ...size, operator: normalizeMgMobile(n.recipient) ? mgOperator(normalizeMgMobile(n.recipient)!) : null } : null,
      consent: n.patient && (n.channel === 'sms' || n.channel === 'email') ? consentLabel(n.patient.patientConsents, n.channel) : null,
      relatedType: n.relatedType, relatedId: n.relatedId,
      lastAttemptAt: n.lastAttemptAt, providerRef: n.providerRef,
    };
  }

  /** Relancer un message en échec ou annulé : il repart au prochain passage. */
  async retry(id: string) {
    const n = await this.prisma.notification.findFirst({ where: { id, channel: { in: ['sms', 'email'] } } });
    if (!n) throw new NotFoundException('Message introuvable');
    if (!['failed', 'cancelled'].includes(n.status)) throw new ConflictException(`Seul un message en échec ou annulé peut être relancé (statut : ${STATUS_FR[n.status]})`);
    await this.prisma.withAudit((tx) => tx.notification.update({ where: { id }, data: { status: 'queued', attempts: 0, scheduledAt: new Date(), errorMessage: null } }));
    return this.findOne(id);
  }

  async cancel(id: string) {
    const n = await this.prisma.notification.findFirst({ where: { id, channel: { in: ['sms', 'email'] } } });
    if (!n) throw new NotFoundException('Message introuvable');
    if (n.status !== 'queued') throw new ConflictException(`Seul un message en attente peut être annulé (statut : ${STATUS_FR[n.status]})`);
    await this.prisma.withAudit((tx) => tx.notification.update({ where: { id }, data: { status: 'cancelled', errorMessage: 'Annulé par le personnel' } }));
    return this.findOne(id);
  }

  async stats(month?: string) {
    const m = month ?? localDate().slice(0, 7);
    const from = localDateTime(`${m}-01`, '00:00');
    const next = new Date(`${m}-01T00:00:00Z`); next.setUTCMonth(next.getUTCMonth() + 1);
    const to = localDateTime(next.toISOString().slice(0, 10), '00:00');
    const s = await this.dispatcher.settings();
    const rows = await this.prisma.$queryRaw<{ channel: string; status: string; n: number; segments: number }[]>`
      SELECT channel::text, status::text, count(*)::int AS n, COALESCE(sum(segments), 0)::int AS segments
        FROM notifications WHERE channel IN ('sms', 'email') AND created_at >= ${from} AND created_at < ${to}
       GROUP BY 1, 2`;
    const byOp = await this.prisma.$queryRaw<{ prefix: string; n: number; segments: number }[]>`
      SELECT substr(recipient, 5, 2) AS prefix, count(*)::int AS n, COALESCE(sum(segments), 0)::int AS segments
        FROM notifications WHERE channel = 'sms' AND status IN ('sent', 'delivered') AND sent_at >= ${from} AND sent_at < ${to}
       GROUP BY 1`;
    const byTpl = await this.prisma.$queryRaw<{ code: string | null; n: number }[]>`
      SELECT template_code AS code, count(*)::int AS n FROM notifications
       WHERE channel IN ('sms', 'email') AND status IN ('sent', 'delivered') AND sent_at >= ${from} AND sent_at < ${to}
       GROUP BY 1 ORDER BY 2 DESC`;
    const channel = (c: string) => {
      const r = rows.filter((x) => x.channel === c);
      const count = (st: string[]) => r.filter((x) => st.includes(x.status)).reduce((a, x) => a + x.n, 0);
      const sent = count(['sent', 'delivered']);
      const failed = count(['failed']);
      return {
        sent, delivered: count(['delivered']), failed, queued: count(['queued', 'sending']), cancelled: count(['cancelled']),
        failureRatePct: sent + failed ? Math.round((failed / (sent + failed)) * 1000) / 10 : 0,
        ...(c === 'sms' ? { segments: r.filter((x) => ['sent', 'delivered'].includes(x.status)).reduce((a, x) => a + x.segments, 0) } : {}),
      };
    };
    const sms = channel('sms');
    const ops = new Map<string, { messages: number; segments: number }>();
    for (const o of byOp) {
      const name = mgOperator(`+261${o.prefix}0000000`);
      const cur = ops.get(name) ?? { messages: 0, segments: 0 };
      ops.set(name, { messages: cur.messages + o.n, segments: cur.segments + o.segments });
    }
    return {
      month: m,
      gateways: { sms: this.dispatcher.sms.name, email: this.dispatcher.mail.name },
      sms: { ...sms, estimatedCostAr: (sms.segments ?? 0) * s.unitCost, unitCostAr: s.unitCost, byOperator: [...ops].map(([operator, v]) => ({ operator, ...v })) },
      email: channel('email'),
      byTemplate: byTpl.map((t) => ({ code: t.code, label: TEMPLATE_FR[t.code ?? ''] ?? t.code, sent: t.n })),
      today: { smsSegments: await this.dispatcher.smsSegmentsToday(), dailyLimit: s.dailyLimit },
      settings: { quietHours: s.quiet, quietNow: this.dispatcher.isQuiet(s), stripAccents: s.stripAccents, maxAttempts: s.maxAttempts },
    };
  }

  /** Envoi de test immédiat vers le numéro ou l'adresse de l'utilisateur. */
  async test(dto: TestMessageDto, user: AuthUser) {
    const facility = await this.prisma.facility.findFirst({ where: { isActive: true } });
    const text = dto.text ?? `Test d'envoi depuis ${facility?.name ?? 'le centre médical'} : la passerelle fonctionne.`;
    let recipient = dto.recipient.trim();
    if (dto.channel === 'sms') {
      const n = normalizeMgMobile(recipient);
      if (!n) throw new BadRequestException('Numéro invalide : indiquez un mobile malgache (032, 033, 034, 037, 038)');
      recipient = n;
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) throw new BadRequestException('Adresse e-mail invalide');
    const n = await this.prisma.withAudit((tx) => tx.notification.create({
      data: {
        channel: dto.channel, templateCode: 'TEST', userId: user.id, recipient, body: text,
        subject: dto.channel === 'email' ? 'Test d\'envoi' : null, status: 'queued', scheduledAt: new Date(Date.now() - 1000),
      },
    }));
    const report = await this.dispatcher.run({ ignoreQuietHours: true });
    const after = await this.prisma.notification.findUniqueOrThrow({ where: { id: n.id } });
    return {
      id: n.id, channel: dto.channel, recipient: dto.channel === 'sms' ? formatMgMobile(recipient) : recipient,
      gateway: dto.channel === 'sms' ? this.dispatcher.sms.name : this.dispatcher.mail.name,
      status: after.status, statusLabel: STATUS_FR[after.status], providerRef: after.providerRef, error: after.errorMessage,
      segments: after.segments, report,
    };
  }

  // ---------------- Modèles ----------------

  async templates() {
    const rows = await this.prisma.notificationTemplate.findMany({ orderBy: [{ code: 'asc' }, { channel: 'asc' }, { language: 'asc' }] });
    return rows.map((t) => ({
      code: t.code, label: TEMPLATE_FR[t.code] ?? t.code, channel: t.channel, channelLabel: CHANNEL_FR[t.channel], language: t.language,
      subject: t.subject, body: t.body, isActive: t.isActive, updatedAt: t.updatedAt, variables: TEMPLATE_VARS[t.code] ?? [],
      ...(t.channel === 'sms' ? { sms: smsSize(toGsm(fill(t.body, SAMPLE_VARS).replace(/\s+/g, ' ').trim())) } : {}),
    }));
  }

  private checkVars(code: string, ...texts: (string | undefined)[]) {
    const allowed = TEMPLATE_VARS[code];
    if (!allowed) return;
    const unknown = [...new Set(texts.flatMap((t) => (t ? usedVars(t) : [])).filter((v) => !allowed.includes(v)))];
    if (unknown.length) {
      throw new BadRequestException(`Variable(s) inconnue(s) : ${unknown.map((v) => `{{${v}}}`).join(', ')}. Autorisées : ${allowed.map((v) => `{{${v}}}`).join(', ')}`);
    }
    for (const t of texts) if (t && (t.match(/\{\{/g)?.length ?? 0) !== (t.match(/\}\}/g)?.length ?? 0)) throw new BadRequestException('Accolades mal fermées : écrivez {{variable}}');
  }

  async updateTemplate(p: TemplateParamsDto, dto: UpdateTemplateDto) {
    const t = await this.prisma.notificationTemplate.findUnique({ where: { code_channel_language: { code: p.code, channel: p.channel, language: p.language } } });
    if (!t) throw new NotFoundException('Modèle introuvable');
    if (p.channel === 'sms' && dto.subject) throw new BadRequestException('Un SMS n\'a pas d\'objet');
    this.checkVars(p.code, dto.body, dto.subject);
    await this.prisma.withAudit((tx) => tx.notificationTemplate.update({
      where: { id: t.id },
      data: { body: dto.body, ...(dto.subject !== undefined ? { subject: dto.subject } : {}), ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}), updatedAt: new Date() },
    }));
    return (await this.templates()).find((x) => x.code === p.code && x.channel === p.channel && x.language === p.language);
  }

  async preview(dto: PreviewTemplateDto) {
    const t = await this.prisma.notificationTemplate.findUnique({ where: { code_channel_language: { code: dto.code, channel: dto.channel, language: dto.language } } });
    if (!t && !dto.body) throw new NotFoundException('Modèle introuvable');
    const body = dto.body ?? t!.body;
    const subject = dto.subject ?? t?.subject ?? undefined;
    this.checkVars(dto.code, body, subject);
    if (dto.channel === 'sms') {
      const raw = fill(body, SAMPLE_VARS).replace(/\s+/g, ' ').trim();
      const s = await this.dispatcher.settings();
      const sent = s.stripAccents ? toGsm(raw) : raw;
      return { channel: 'sms', text: sent, original: raw, ...smsSize(sent), withoutFilter: smsSize(raw), stripAccents: s.stripAccents };
    }
    const facility = await this.prisma.facility.findFirst({ where: { isActive: true } });
    const subj = fill(subject ?? '', SAMPLE_VARS);
    const text = fill(body, SAMPLE_VARS);
    return { channel: 'email', subject: subj, text, html: emailHtml(subj, text, { name: facility?.name ?? 'Centre Médical', address: facility?.address, phone: facility?.phone }) };
  }

  // ---------------- Accusés de réception ----------------

  async receipt(dto: DeliveryReceiptDto) {
    const orange = dto.deliveryInfoNotification;
    let n = null;
    let delivered: boolean;
    let error: string | undefined = dto.error;
    if (orange) {
      const st = orange.deliveryInfo?.deliveryStatus ?? '';
      delivered = st === 'DeliveredToTerminal';
      if (!delivered && !['DeliveryImpossible', 'DeliveryUncertain'].includes(st)) return { updated: false, reason: `Statut intermédiaire ignoré : ${st}` };
      if (!delivered) error = `Opérateur : ${st}`;
      if (orange.callbackData && /^[0-9a-f-]{36}$/i.test(orange.callbackData)) n = await this.prisma.notification.findFirst({ where: { id: orange.callbackData, channel: 'sms' } });
    } else {
      if (!dto.ref || !dto.status) throw new BadRequestException('Indiquez ref et status (delivered ou failed)');
      delivered = dto.status === 'delivered';
      n = await this.prisma.notification.findFirst({ where: { providerRef: dto.ref, channel: { in: ['sms', 'email'] } } });
    }
    if (!n) return { updated: false, reason: 'Message inconnu' };
    if (!['sent', 'delivered'].includes(n.status)) return { updated: false, reason: `Statut actuel : ${STATUS_FR[n.status]}` };
    await this.prisma.notification.update({
      where: { id: n.id },
      data: delivered ? { status: 'delivered', deliveredAt: new Date() } : { status: 'failed', errorMessage: error ?? 'Non reçu par le destinataire' },
    });
    return { updated: true, id: n.id, status: delivered ? 'delivered' : 'failed' };
  }

  private summary(n: Prisma.NotificationGetPayload<{ include: { patient: true } }>) {
    return {
      id: n.id, channel: n.channel, channelLabel: CHANNEL_FR[n.channel] ?? n.channel, template: n.templateCode,
      templateLabel: TEMPLATE_FR[n.templateCode ?? ''] ?? n.templateCode,
      recipient: n.channel === 'sms' && normalizeMgMobile(n.recipient) ? formatMgMobile(normalizeMgMobile(n.recipient)!) : n.recipient,
      patient: n.patient ? { id: n.patient.id, patientNo: n.patient.patientNo, name: `${n.patient.lastName} ${n.patient.firstName}` } : null,
      status: n.status, statusLabel: STATUS_FR[n.status], preview: n.body.slice(0, 80) + (n.body.length > 80 ? '…' : ''),
      scheduledAt: n.scheduledAt, sentAt: n.sentAt, deliveredAt: n.deliveredAt, attempts: n.attempts, segments: n.segments,
      error: n.errorMessage, createdAt: n.createdAt,
    };
  }
}
