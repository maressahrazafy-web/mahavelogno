import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import { paginate } from '../common/pagination.js';
import { addDays, localDate, localDateTime } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { BillingService, METHOD_FR } from './billing.service.js';
import type { CloseSessionDto, DailyReportQueryDto, OpenSessionDto, PaymentDto, RefundDto, SessionsQueryDto } from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
const r2 = (x: number) => Math.round(x * 100) / 100;
const MOBILE = ['mvola', 'orange_money', 'airtel_money'];
/** Préfixes des opérateurs à Madagascar. */
const OPERATOR_PREFIX: Record<string, string[]> = { mvola: ['34', '38'], orange_money: ['32', '37'], airtel_money: ['33'] };
const SESSION_FR: Record<string, string> = { open: 'Ouverte', closed: 'Clôturée (à valider)', validated: 'Validée' };

/** « 034 12 345 67 », « +261341234567 » -> « +261341234567 » ; null si invalide. */
export function normalizeMgPhone(raw: string): string | null {
  let d = raw.replace(/[^\d]/g, '');
  if (d.startsWith('261')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  return /^3[2-9]\d{7}$/.test(d) ? `+261${d}` : null;
}

@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly billing: BillingService,
    private readonly notifications: NotificationsService,
  ) {}

  // ------------------------------------------------------------------
  // Encaissement
  // ------------------------------------------------------------------
  /**
   * Encaissement (partiel ou total). L'en-tête Idempotency-Key évite un double
   * encaissement si la requête est renvoyée (réseau coupé, double clic).
   * Mobile money : le caissier saisit la référence reçue par SMS par le patient.
   */
  async pay(invoiceId: string, dto: PaymentDto, idemKey: string | undefined, user: AuthUser) {
    await this.billing.staffOf(user);
    if (!idemKey || idemKey.length < 8 || idemKey.length > 100) {
      throw new BadRequestException('En-tête Idempotency-Key obligatoire (8 à 100 caractères, un identifiant unique par encaissement)');
    }
    const replay = await this.prisma.payment.findUnique({ where: { idempotencyKey: idemKey } });
    if (replay) {
      if (replay.invoiceId !== invoiceId || num(replay.amount) !== dto.amount || replay.method !== dto.method) {
        throw new ConflictException('Cette clé Idempotency-Key a déjà servi pour un autre encaissement');
      }
      return { ...(await this.receipt(replay.id)), replayed: true };
    }

    let payerPhone: string | null = null;
    if (MOBILE.includes(dto.method)) {
      if (!dto.payerPhone) throw new BadRequestException(`${METHOD_FR[dto.method]} : indiquez le numéro du payeur (payerPhone)`);
      payerPhone = normalizeMgPhone(dto.payerPhone);
      if (!payerPhone) throw new BadRequestException('Numéro de téléphone malgache invalide (ex. 034 12 345 67)');
      if (!OPERATOR_PREFIX[dto.method].includes(payerPhone.slice(4, 6))) {
        throw new BadRequestException(`Le numéro 0${payerPhone.slice(4, 6)}… n'est pas un numéro ${METHOD_FR[dto.method]} (préfixes ${OPERATOR_PREFIX[dto.method].map((p) => `0${p}`).join(', ')})`);
      }
    }
    if (dto.method !== 'cash' && !dto.providerRef) {
      throw new BadRequestException(MOBILE.includes(dto.method)
        ? 'Indiquez la référence de la transaction reçue par SMS (providerRef)'
        : dto.method === 'cheque' ? 'Indiquez le numéro du chèque (providerRef)' : 'Indiquez la référence du terminal ou du virement (providerRef)');
    }
    if (dto.method === 'cash' && dto.amountTendered != null && dto.amountTendered < dto.amount) {
      throw new BadRequestException(`Somme remise (${dto.amountTendered} Ar) inférieure au montant encaissé (${dto.amount} Ar)`);
    }
    const session = await this.prisma.cashSession.findFirst({ where: { cashierId: user.id, status: 'open' } });
    if (dto.method === 'cash' && !session) throw new ConflictException('Ouvrez votre caisse avant d\'encaisser des espèces (POST /billing/cash-sessions/open)');
    if (dto.providerRef && (await this.prisma.payment.findFirst({ where: { method: dto.method, providerRef: dto.providerRef } }))) {
      throw new ConflictException(`La transaction ${dto.providerRef} a déjà été enregistrée`);
    }

    const paymentId = await this.prisma.withAudit(async (tx) => {
      await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
      const inv = await tx.invoice.findUnique({ where: { id: invoiceId } });
      if (!inv) throw new NotFoundException('Facture introuvable');
      if (inv.status === 'cancelled') throw new ConflictException('Cette facture est annulée');
      if (inv.status === 'paid') throw new ConflictException(`La facture ${inv.invoiceNo} est déjà payée`);
      if (inv.status === 'draft') throw new ConflictException('Facture en brouillon : émettez-la d\'abord');
      const balance = r2(num(inv.patientShare) - num(inv.amountPaid));
      if (dto.amount > balance) throw new BadRequestException(`Montant supérieur au reste à payer (${balance} Ar)`);
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('REC') AS no`;
      const p = await tx.payment.create({
        data: {
          receiptNo: no, invoiceId, cashSessionId: session?.id ?? null, method: dto.method, amount: dto.amount, status: 'succeeded',
          payerPhone, providerRef: dto.providerRef ?? null, idempotencyKey: idemKey, receivedBy: user.id, paidAt: new Date(),
          providerPayload: dto.method === 'cash' && dto.amountTendered ? { tendered: dto.amountTendered, change: r2(dto.amountTendered - dto.amount) } : undefined,
        },
      });
      if (r2(balance - dto.amount) === 0) await this.releaseDispensations(tx, invoiceId, inv.invoiceNo);
      // Reçu par e-mail (PDF joint) si le patient a accepté les e-mails
      if (inv.patientId) {
        await this.notifications.queuePaymentReceipt(tx, { paymentId: p.id, patientId: inv.patientId, amount: dto.amount, receiptNo: no, invoiceNo: inv.invoiceNo });
      }
      return p.id;
    });
    return this.receipt(paymentId);
  }

  /** Remboursement (responsable financier). La facture est recalculée par la base. */
  async refund(paymentId: string, dto: RefundDto, user: AuthUser) {
    const p = await this.prisma.payment.findUnique({ where: { id: paymentId }, include: { refunds: true, invoice: true } });
    if (!p) throw new NotFoundException('Paiement introuvable');
    if (!['succeeded', 'refunded'].includes(p.status)) throw new ConflictException('Seul un paiement encaissé peut être remboursé');
    const already = p.refunds.reduce((s, r) => s + num(r.amount), 0);
    const max = r2(num(p.amount) - already);
    if (dto.amount > max) throw new BadRequestException(`Au plus ${max} Ar peuvent être remboursés sur ce paiement`);
    const method = dto.method ?? p.method;
    if (MOBILE.includes(method) && !dto.providerRef) throw new BadRequestException('Indiquez la référence de l\'envoi mobile money (providerRef)');
    const session = await this.prisma.cashSession.findFirst({ where: { cashierId: user.id, status: 'open' } });
    if (method === 'cash' && !session && p.cashSessionId) {
      const orig = await this.prisma.cashSession.findUnique({ where: { id: p.cashSessionId } });
      if (orig?.status !== 'open') throw new ConflictException('Remboursement en espèces : ouvrez une caisse (la session d\'origine est clôturée)');
    }
    await this.prisma.withAudit(async (tx) => {
      await tx.refund.create({
        data: {
          paymentId, method, amount: dto.amount, reason: dto.reason, approvedBy: user.id, providerRef: dto.providerRef ?? null,
          cashSessionId: method === 'cash' ? (session?.id ?? p.cashSessionId) : session?.id ?? null,
        },
      });
      if (dto.amount === max) await tx.payment.update({ where: { id: paymentId }, data: { status: 'refunded' } });
      // médicaments pas encore remis : la délivrance attend de nouveau le paiement
      const lines = await tx.invoiceLine.findMany({ where: { invoiceId: p.invoiceId, sourceType: 'dispensation_line' }, select: { sourceId: true } });
      if (lines.length) {
        await tx.dispensation.updateMany({
          where: { status: 'prepared', dispensationLines: { some: { id: { in: lines.map((l) => l.sourceId!) } } } }, data: { status: 'awaiting_payment' },
        });
      }
    });
    return this.billing.findOne(p.invoiceId);
  }

  async receipt(paymentId: string) {
    const p = await this.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const invoice = await this.billing.findOne(p.invoiceId);
    const payload = p.providerPayload as { tendered?: number; change?: number } | null;
    return {
      receipt: {
        id: p.id, receiptNo: p.receiptNo, method: p.method, methodLabel: METHOD_FR[p.method], amount: num(p.amount), paidAt: p.paidAt,
        payerPhone: p.payerPhone, providerRef: p.providerRef, tendered: payload?.tendered ?? null, change: payload?.change ?? null,
      },
      invoice,
    };
  }

  /** Facture de pharmacie soldée : la délivrance devient « à remettre » et le pharmacien est prévenu. */
  private async releaseDispensations(tx: Tx, invoiceId: string, invoiceNo: string) {
    const lines = await tx.invoiceLine.findMany({ where: { invoiceId, sourceType: 'dispensation_line' }, select: { sourceId: true } });
    if (!lines.length) return;
    const disps = await tx.dispensation.findMany({
      where: { status: 'awaiting_payment', dispensationLines: { some: { id: { in: lines.map((l) => l.sourceId!) } } } }, include: { patient: true },
    });
    for (const d of disps) {
      await tx.dispensation.update({ where: { id: d.id }, data: { status: 'prepared' } });
      await this.notifications.notifyStaff(tx, d.pharmacistId, `Payée : ${d.dispensationNo}`,
        `Facture ${invoiceNo} réglée${d.patient ? ` par ${d.patient.lastName} ${d.patient.firstName}` : ''} : médicaments à remettre.`,
        { type: 'dispensation', id: d.id, patientId: d.patientId ?? undefined });
    }
  }

  // ------------------------------------------------------------------
  // Sessions de caisse
  // ------------------------------------------------------------------
  async openSession(dto: OpenSessionDto, user: AuthUser) {
    const staff = await this.billing.staffOf(user);
    const open = await this.prisma.cashSession.findFirst({ where: { cashierId: user.id, status: 'open' } });
    if (open) throw new ConflictException({ code: 'SESSION_OPEN', sessionId: open.id, message: 'Vous avez déjà une caisse ouverte : clôturez-la d\'abord' });
    const s = await this.prisma.withAudit((tx) => tx.cashSession.create({
      data: { facilityId: staff.facilityId, cashierId: user.id, openingFloat: dto.openingFloat, registerLabel: dto.registerLabel ?? 'CAISSE-1' },
    }));
    return this.session(s.id);
  }

  async currentSession(user: AuthUser) {
    const s = await this.prisma.cashSession.findFirst({ where: { cashierId: user.id, status: 'open' } });
    if (!s) throw new NotFoundException('Aucune caisse ouverte (POST /billing/cash-sessions/open)');
    return this.session(s.id);
  }

  /** Clôture : espèces attendues = fond + encaissements − remboursements en espèces. */
  async closeSession(id: string, dto: CloseSessionDto, user: AuthUser) {
    const s = await this.prisma.cashSession.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Session de caisse introuvable');
    if (s.cashierId !== user.id) throw new ForbiddenException('Vous ne pouvez clôturer que votre propre caisse');
    if (s.status !== 'open') throw new ConflictException('Cette caisse est déjà clôturée');
    const { expectedCash } = await this.totals(id, num(s.openingFloat));
    const diff = r2(dto.declaredCash - expectedCash);
    const tolerance = await this.setting(s.facilityId, 'billing.cash_difference_tolerance', 1000);
    if (Math.abs(diff) > tolerance && !dto.notes) {
      throw new BadRequestException({
        code: 'CASH_DIFFERENCE', expectedCash, declaredCash: dto.declaredCash, difference: diff,
        message: `Écart de ${diff > 0 ? '+' : ''}${diff} Ar (attendu ${expectedCash} Ar) : recomptez ou expliquez l'écart (notes)`,
      });
    }
    await this.prisma.withAudit((tx) => tx.cashSession.update({
      where: { id }, data: { status: 'closed', closedAt: new Date(), expectedCash, declaredCash: dto.declaredCash, closingNotes: dto.notes ?? null },
    }));
    return this.session(id);
  }

  async validateSession(id: string, user: AuthUser) {
    const s = await this.prisma.cashSession.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Session de caisse introuvable');
    if (s.status === 'open') throw new ConflictException('La caisse doit d\'abord être clôturée par le caissier');
    if (s.status === 'validated') throw new ConflictException('Cette clôture est déjà validée');
    if (s.cashierId === user.id) throw new ForbiddenException('Vous ne pouvez pas valider votre propre clôture');
    await this.prisma.withAudit((tx) => tx.cashSession.update({ where: { id }, data: { status: 'validated', validatedBy: user.id, validatedAt: new Date() } }));
    return this.session(id);
  }

  async listSessions(q: SessionsQueryDto) {
    const where: Prisma.CashSessionWhereInput = q.status ? { status: q.status } : {};
    const [rows, total] = await Promise.all([
      this.prisma.cashSession.findMany({ where, include: { cashier: true }, orderBy: { openedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.cashSession.count({ where }),
    ]);
    return paginate(rows.map((s) => ({
      id: s.id, register: s.registerLabel, cashier: s.cashier.email, status: s.status, statusLabel: SESSION_FR[s.status],
      openedAt: s.openedAt, closedAt: s.closedAt, expectedCash: s.expectedCash == null ? null : num(s.expectedCash),
      declaredCash: s.declaredCash == null ? null : num(s.declaredCash), difference: s.difference == null ? null : num(s.difference),
    })), total, q);
  }

  async session(id: string) {
    const s = await this.prisma.cashSession.findUniqueOrThrow({ where: { id }, include: { cashier: true, validatedByUser: true } });
    const t = await this.totals(id, num(s.openingFloat));
    return {
      id: s.id, register: s.registerLabel, cashier: s.cashier.email, status: s.status, statusLabel: SESSION_FR[s.status],
      openedAt: s.openedAt, closedAt: s.closedAt, openingFloat: num(s.openingFloat),
      byMethod: t.byMethod, payments: t.count, cashRefunds: t.cashRefunds,
      expectedCash: s.expectedCash == null ? t.expectedCash : num(s.expectedCash),
      declaredCash: s.declaredCash == null ? null : num(s.declaredCash),
      difference: s.difference == null ? null : num(s.difference),
      closingNotes: s.closingNotes, validatedBy: s.validatedByUser?.email ?? null, validatedAt: s.validatedAt,
    };
  }

  private async totals(sessionId: string, float: number) {
    const [pays, refunds] = await Promise.all([
      this.prisma.payment.groupBy({ by: ['method'], where: { cashSessionId: sessionId, status: { in: ['succeeded', 'refunded'] } }, _sum: { amount: true }, _count: true }),
      this.prisma.refund.aggregate({ where: { cashSessionId: sessionId, method: 'cash' }, _sum: { amount: true } }),
    ]);
    const byMethod = Object.fromEntries(pays.map((p) => [p.method, num(p._sum.amount)]));
    const cashRefunds = num(refunds._sum.amount);
    return {
      byMethod: pays.map((p) => ({ method: p.method, label: METHOD_FR[p.method], amount: num(p._sum.amount), count: p._count })),
      count: pays.reduce((s, p) => s + p._count, 0),
      cashRefunds,
      expectedCash: r2(float + (byMethod.cash ?? 0) - cashRefunds),
    };
  }

  // ------------------------------------------------------------------
  // Rapport du jour
  // ------------------------------------------------------------------
  async dailyReport(q: DailyReportQueryDto) {
    const day = q.date ?? localDate();
    const from = localDateTime(day, '00:00'), to = localDateTime(addDays(day, 1), '00:00');
    const [pays, refunds, issued, lines, outstanding, sessions] = await Promise.all([
      this.prisma.payment.groupBy({ by: ['method'], where: { paidAt: { gte: from, lt: to }, status: { in: ['succeeded', 'refunded'] } }, _sum: { amount: true }, _count: true }),
      this.prisma.refund.aggregate({ where: { refundedAt: { gte: from, lt: to } }, _sum: { amount: true }, _count: true }),
      this.prisma.invoice.aggregate({ where: { kind: 'invoice', issuedAt: { gte: from, lt: to }, status: { not: 'cancelled' } }, _sum: { total: true, insurerShare: true, discountAmount: true }, _count: true }),
      this.prisma.invoiceLine.groupBy({ by: ['itemType'], where: { invoice: { kind: 'invoice', issuedAt: { gte: from, lt: to }, status: { not: 'cancelled' } } }, _sum: { lineTotal: true } }),
      this.prisma.invoice.aggregate({ where: { kind: 'invoice', status: { in: ['issued', 'partially_paid'] } }, _sum: { patientShare: true, amountPaid: true }, _count: true }),
      this.prisma.cashSession.findMany({ where: { openedAt: { gte: from, lt: to } }, include: { cashier: true } }),
    ]);
    const collected = pays.reduce((s, p) => s + num(p._sum.amount), 0);
    const ITEM: Record<string, string> = { consultation: 'Consultations', act: 'Actes', drug: 'Médicaments', lab_test: 'Analyses', imaging: 'Imagerie', room_day: 'Hospitalisation', nursing: 'Soins', other: 'Autres' };
    return {
      date: day,
      collected: { total: collected, refunds: num(refunds._sum.amount), net: r2(collected - num(refunds._sum.amount)),
        byMethod: pays.map((p) => ({ method: p.method, label: METHOD_FR[p.method], amount: num(p._sum.amount), count: p._count })) },
      invoiced: { count: issued._count, total: num(issued._sum.total), insurerShare: num(issued._sum.insurerShare), discounts: num(issued._sum.discountAmount),
        byType: lines.map((l) => ({ type: l.itemType, label: ITEM[l.itemType], amount: num(l._sum.lineTotal) })).sort((a, b) => b.amount - a.amount) },
      outstanding: { invoices: outstanding._count, amount: r2(num(outstanding._sum.patientShare) - num(outstanding._sum.amountPaid)) },
      sessions: sessions.map((s) => ({ id: s.id, cashier: s.cashier.email, status: s.status, statusLabel: SESSION_FR[s.status], difference: s.difference == null ? null : num(s.difference) })),
    };
  }

  private async setting(facilityId: string, key: string, def: number) {
    const rows = await this.prisma.setting.findMany({ where: { key, OR: [{ facilityId }, { facilityId: null }] } });
    const v = Number((rows.find((x) => x.facilityId === facilityId) ?? rows[0])?.value ?? def);
    return Number.isFinite(v) ? v : def;
  }
}
