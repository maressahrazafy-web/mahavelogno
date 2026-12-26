import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService, type Tx } from '../prisma/prisma.service.js';
import { paginate } from '../common/pagination.js';
import { localDate, addDays } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import { ar, day, facilityOf, frDay, num, numSetting, r2, requireAny } from './common.js';
import { PO_STATUS_FR, type CreateOrderDto, type OrdersQueryDto, type ReceiveOrderDto, type SendOrderDto, type UpdateOrderDto } from './dto.js';

const READ = ['pharmacy:order', 'procurement:approve', 'pharmacy:stock_manage'];
const OPEN = ['draft', 'sent', 'partially_received'] as const;
const today = () => new Date(`${localDate()}T00:00:00.000Z`);
const roundUp = (q: number) => { const step = q > 1000 ? 100 : q > 100 ? 50 : 10; return Math.ceil(q / step) * step; };

export interface Suggestion {
  drugId: string; code: string; name: string; unit: string; isCritical: boolean;
  available: number; onOrder: number; inDraft: number; dailyUse: number; coverageDays: number | null; reorderLevel: number;
  reorderPoint: number; suggestedQty: number; urgency: 'rupture' | 'critique' | 'a_commander'; urgencyLabel: string;
  supplierId: string | null; supplier: string | null; leadTimeDays: number; lastUnitCost: number | null; estimatedAmount: number;
}

type OrderFull = Prisma.PurchaseOrderGetPayload<{
  include: { supplier: true; createdByUser: true; approvedByUser: true; purchaseOrderLines: { include: { drug: true } } };
}>;

/**
 * Commandes fournisseurs : proposition, brouillon, validation, envoi, réception (partielle), clôture.
 * La réception crée les lots et les entrées de stock, reliées à la ligne de commande.
 */
@Injectable()
export class OrdersService {
  constructor(private readonly prisma: PrismaService) {}

  // ---------------- Propositions ----------------

  /**
   * Médicaments à commander : consommation des 90 derniers jours, stock utilisable,
   * quantités déjà commandées, délai du fournisseur, nombre de jours de stock visé.
   */
  async suggestions(user: AuthUser, supplierId?: string): Promise<{ coverageDays: number; items: Suggestion[]; byLevel: Record<string, number> }> {
    requireAny(user, READ);
    const f = await facilityOf(this.prisma, user);
    const coverage = await numSetting(this.prisma, f, 'procurement.coverage_days', 60);
    const rows = await this.prisma.$queryRaw<{
      id: string; code: string; name: string; unit: string; reorder_level: number; is_critical: boolean; used: number; available: number;
      on_order: number; in_draft: number; supplier_id: string | null; supplier: string | null; lead: number | null; unit_cost: number | null;
    }[]>`
      WITH cons AS (
        SELECT b.drug_id, sum(-m.quantity)::float AS used
          FROM stock_movements m JOIN stock_batches b ON b.id = m.batch_id
         WHERE b.facility_id = ${f}::uuid AND m.movement_type IN ('dispensation', 'administration', 'return_patient')
           AND m.performed_at >= now() - interval '90 days'
         GROUP BY 1),
      stock AS (
        SELECT drug_id, COALESCE(sum(GREATEST(qty_on_hand - qty_reserved, 0)) FILTER (WHERE NOT is_quarantined AND expiry_date > CURRENT_DATE), 0)::int AS available
          FROM stock_batches WHERE facility_id = ${f}::uuid GROUP BY 1),
      ord AS (
        SELECT l.drug_id,
               COALESCE(sum(l.qty_ordered - l.qty_received) FILTER (WHERE po.status IN ('sent', 'partially_received')), 0)::int AS on_order,
               COALESCE(sum(l.qty_ordered) FILTER (WHERE po.status = 'draft'), 0)::int AS in_draft
          FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.purchase_order_id
         WHERE po.facility_id = ${f}::uuid GROUP BY 1),
      last_po AS (
        SELECT DISTINCT ON (l.drug_id) l.drug_id, po.supplier_id, l.unit_cost::float AS unit_cost
          FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.purchase_order_id
         WHERE po.facility_id = ${f}::uuid AND po.status <> 'cancelled'
         ORDER BY l.drug_id, po.created_at DESC),
      last_batch AS (
        SELECT DISTINCT ON (drug_id) drug_id, supplier_id, unit_cost::float AS unit_cost
          FROM stock_batches WHERE facility_id = ${f}::uuid AND supplier_id IS NOT NULL
         ORDER BY drug_id, received_at DESC)
      SELECT d.id, d.code, d.name, d.dispensing_unit AS unit, d.reorder_level, d.is_critical,
             COALESCE(c.used, 0)::float AS used, COALESCE(s.available, 0)::int AS available,
             COALESCE(o.on_order, 0)::int AS on_order, COALESCE(o.in_draft, 0)::int AS in_draft,
             sup.id AS supplier_id, sup.name AS supplier, sup.lead_time_days::int AS lead,
             COALESCE(lp.unit_cost, lb.unit_cost) AS unit_cost
        FROM drugs d
        LEFT JOIN cons c ON c.drug_id = d.id
        LEFT JOIN stock s ON s.drug_id = d.id
        LEFT JOIN ord o ON o.drug_id = d.id
        LEFT JOIN last_po lp ON lp.drug_id = d.id
        LEFT JOIN last_batch lb ON lb.drug_id = d.id
        LEFT JOIN suppliers sup ON sup.id = COALESCE(lp.supplier_id, lb.supplier_id) AND sup.is_active
       WHERE d.is_active
       ORDER BY d.name`;

    const items: Suggestion[] = [];
    for (const r of rows) {
      if (supplierId && r.supplier_id !== supplierId) continue;
      const daily = Math.max(0, r.used) / 90;
      const lead = r.lead ?? 7;
      const reorderPoint = Math.max(r.reorder_level, Math.ceil(daily * (lead + 14)));
      const position = r.available + r.on_order + r.in_draft;
      if (position >= reorderPoint) continue;
      const target = Math.max(r.reorder_level * 2, Math.ceil(daily * (coverage + lead)));
      const qty = roundUp(Math.max(target - position, 1));
      const coverageDays = daily > 0 ? Math.floor(r.available / daily) : null;
      const urgency = r.available === 0 ? 'rupture' : coverageDays !== null && coverageDays < lead ? 'critique' : 'a_commander';
      items.push({
        drugId: r.id, code: r.code, name: r.name, unit: r.unit, isCritical: r.is_critical,
        available: r.available, onOrder: r.on_order, inDraft: r.in_draft, dailyUse: r2(daily), coverageDays, reorderLevel: r.reorder_level,
        reorderPoint, suggestedQty: qty, urgency,
        urgencyLabel: urgency === 'rupture' ? 'Rupture' : urgency === 'critique' ? `Épuisé avant la livraison (${coverageDays} j de stock, délai ${lead} j)` : 'Sous le point de commande',
        supplierId: r.supplier_id, supplier: r.supplier, leadTimeDays: lead, lastUnitCost: r.unit_cost,
        estimatedAmount: r2(qty * (r.unit_cost ?? 0)),
      });
    }
    const rank = { rupture: 0, critique: 1, a_commander: 2 };
    items.sort((a, b) => rank[a.urgency] - rank[b.urgency] || Number(b.isCritical) - Number(a.isCritical) || a.name.localeCompare(b.name));
    return {
      coverageDays: coverage, items,
      byLevel: { rupture: items.filter((i) => i.urgency === 'rupture').length, critique: items.filter((i) => i.urgency === 'critique').length, a_commander: items.filter((i) => i.urgency === 'a_commander').length },
    };
  }

  // ---------------- Lecture ----------------

  async list(q: OrdersQueryDto, user: AuthUser) {
    requireAny(user, READ);
    const f = await facilityOf(this.prisma, user);
    const where: Prisma.PurchaseOrderWhereInput = {
      facilityId: f,
      ...(q.status ? { status: q.status } : q.open || q.late ? { status: { in: q.late ? ['sent', 'partially_received'] : [...OPEN] } } : {}),
      ...(q.late ? { expectedAt: { lt: today() } } : {}),
      ...(q.supplierId ? { supplierId: q.supplierId } : {}),
      ...(q.q ? { orderNo: { contains: q.q.trim(), mode: 'insensitive' } } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.purchaseOrder.findMany({
        where, include: { supplier: true, purchaseOrderLines: true, createdByUser: true, approvedByUser: true },
        orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize,
      }),
      this.prisma.purchaseOrder.count({ where }),
    ]);
    const threshold = await numSetting(this.prisma, f, 'procurement.approval_threshold', 1_000_000);
    return paginate(rows.map((po) => {
      const ordered = po.purchaseOrderLines.reduce((s, l) => s + l.qtyOrdered, 0);
      const received = po.purchaseOrderLines.reduce((s, l) => s + l.qtyReceived, 0);
      return {
        id: po.id, orderNo: po.orderNo, status: po.status, statusLabel: PO_STATUS_FR[po.status],
        supplier: { id: po.supplier.id, name: po.supplier.name }, lines: po.purchaseOrderLines.length,
        totalAmount: num(po.totalAmount), receivedPct: ordered ? Math.round((received / ordered) * 100) : 0,
        orderedAt: po.orderedAt, expectedAt: po.expectedAt, late: this.isLate(po), needsApproval: po.status === 'draft' && num(po.totalAmount) >= threshold && !po.approvedBy,
        createdBy: po.createdByUser?.email ?? null, approvedBy: po.approvedByUser?.email ?? null, createdAt: po.createdAt,
      };
    }), total, q);
  }

  async findOne(id: string, user: AuthUser) {
    requireAny(user, READ);
    const po = await this.load(id, await facilityOf(this.prisma, user));
    return this.detail(po);
  }

  // ---------------- Brouillon ----------------

  async create(dto: CreateOrderDto, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const supplier = await this.prisma.supplier.findFirst({ where: { id: dto.supplierId, isActive: true } });
    if (!supplier) throw new BadRequestException('Fournisseur introuvable ou archivé (voir GET /procurement/suppliers)');
    let lines = dto.lines ?? [];
    if (dto.fromSuggestions) {
      if (lines.length) throw new BadRequestException('Choisissez : des lignes, ou fromSuggestions, pas les deux');
      const s = await this.suggestions(user, supplier.id);
      lines = s.items.map((i) => ({ drugId: i.drugId, quantity: i.suggestedQty, unitCost: i.lastUnitCost ?? undefined }));
      if (!lines.length) throw new ConflictException(`Rien à commander chez ${supplier.name} pour l'instant`);
    }
    if (!lines.length) throw new BadRequestException('Ajoutez au moins une ligne (ou fromSuggestions : true)');
    const resolved = await this.resolveLines(lines, f);
    const id = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('CMD', ${f}::uuid) AS no`;
      const po = await tx.purchaseOrder.create({
        data: {
          orderNo: no, facilityId: f, supplierId: supplier.id, status: 'draft', createdBy: user.id,
          supplierReference: dto.supplierReference ?? null, notes: dto.notes ?? null, totalAmount: this.total(resolved),
          purchaseOrderLines: { create: resolved.map((l) => ({ drugId: l.drugId, qtyOrdered: l.quantity, unitCost: l.unitCost })) },
        },
      });
      return po.id;
    });
    return { ...(await this.findOne(id, user)), warnings: resolved.flatMap((l) => l.warning ? [l.warning] : []) };
  }

  async update(id: string, dto: UpdateOrderDto, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const po = await this.load(id, f);
    if (po.status !== 'draft') throw new ConflictException(`Seul un brouillon se modifie (statut : ${PO_STATUS_FR[po.status]})`);
    const resolved = dto.lines ? await this.resolveLines(dto.lines, f) : null;
    await this.prisma.withAudit(async (tx) => {
      if (resolved) {
        await tx.purchaseOrderLine.deleteMany({ where: { purchaseOrderId: id } });
        await tx.purchaseOrderLine.createMany({ data: resolved.map((l) => ({ purchaseOrderId: id, drugId: l.drugId, qtyOrdered: l.quantity, unitCost: l.unitCost })) });
      }
      await tx.purchaseOrder.update({
        where: { id },
        data: {
          ...(resolved ? { totalAmount: this.total(resolved), approvedBy: null, approvedAt: null } : {}),   // une modification annule la validation
          ...(dto.supplierReference !== undefined ? { supplierReference: dto.supplierReference } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        },
      });
    });
    return { ...(await this.findOne(id, user)), warnings: resolved?.flatMap((l) => l.warning ? [l.warning] : []) ?? [] };
  }

  // ---------------- Validation et envoi ----------------

  /** Validation par le responsable financier (obligatoire au-dessus du seuil). */
  async approve(id: string, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const po = await this.load(id, f);
    if (po.status !== 'draft') throw new ConflictException(`Seul un brouillon se valide (statut : ${PO_STATUS_FR[po.status]})`);
    if (po.approvedBy) throw new ConflictException('Commande déjà validée');
    if (po.createdBy === user.id) throw new ConflictException('La validation doit être faite par une autre personne que celle qui a préparé la commande');
    await this.prisma.withAudit((tx) => tx.purchaseOrder.update({ where: { id }, data: { approvedBy: user.id, approvedAt: new Date() } }));
    return this.findOne(id, user);
  }

  async send(id: string, dto: SendOrderDto, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const po = await this.load(id, f);
    if (po.status !== 'draft') throw new ConflictException(`Commande déjà envoyée ou close (statut : ${PO_STATUS_FR[po.status]})`);
    if (!po.purchaseOrderLines.length) throw new ConflictException('Commande vide');
    const threshold = await numSetting(this.prisma, f, 'procurement.approval_threshold', 1_000_000);
    if (num(po.totalAmount) >= threshold && !po.approvedBy) {
      throw new ConflictException(`Commande de ${ar(num(po.totalAmount))} : la validation du responsable financier est obligatoire à partir de ${ar(threshold)}`);
    }
    if (!po.supplier.isActive) throw new ConflictException('Ce fournisseur est archivé');
    if (dto.emailSupplier && !po.supplier.email) throw new BadRequestException(`${po.supplier.name} n'a pas d'adresse e-mail : renseignez-la (PATCH /procurement/suppliers/…) ou envoyez le PDF autrement`);
    const expected = dto.expectedAt ?? addDays(localDate(), po.supplier.leadTimeDays);
    if (expected < localDate()) throw new BadRequestException('La date de livraison souhaitée est déjà passée');
    await this.prisma.withAudit(async (tx) => {
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'sent', orderedAt: new Date(), expectedAt: new Date(`${expected}T00:00:00.000Z`) } });
      if (dto.emailSupplier) await this.queueSupplierEmail(tx, po, expected, user);
    });
    return this.findOne(id, user);
  }

  private async queueSupplierEmail(tx: Tx, po: OrderFull, expected: string, user: AuthUser) {
    const tpl = await tx.notificationTemplate.findFirst({ where: { code: 'PURCHASE_ORDER', channel: 'email', language: 'fr', isActive: true } });
    if (!tpl) throw new ConflictException('Modèle d\'e-mail PURCHASE_ORDER introuvable (migration 011)');
    const facility = await tx.facility.findFirst({ where: { isActive: true } });
    const vars: Record<string, string> = {
      'order.no': po.orderNo, 'order.lines': String(po.purchaseOrderLines.length), 'order.total': ar(num(po.totalAmount)).replace(' Ar', ''),
      'order.expected': frDay(new Date(`${expected}T00:00:00.000Z`)), 'clinic.phone': facility?.phone ?? '',
    };
    const fill = (t: string) => t.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => vars[k] ?? '');
    await tx.notification.create({
      data: {
        channel: 'email', templateCode: 'PURCHASE_ORDER', userId: user.id, recipient: po.supplier.email!, subject: fill(tpl.subject ?? po.orderNo),
        body: fill(tpl.body), relatedType: 'purchase_order', relatedId: po.id, status: 'queued', scheduledAt: new Date(),
      },
    });
  }

  // ---------------- Réception ----------------

  /** Réception d'une livraison (complète ou partielle) : lots créés, entrées de stock, reste à recevoir. */
  async receive(id: string, dto: ReceiveOrderDto, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const po = await this.load(id, f);
    if (!['sent', 'partially_received'].includes(po.status)) {
      throw new ConflictException(po.status === 'draft' ? 'Envoyez d\'abord la commande au fournisseur' : `Commande ${PO_STATUS_FR[po.status].toLowerCase()} : réception impossible`);
    }
    const byLine = new Map(po.purchaseOrderLines.map((l) => [l.id, l]));
    const keys = dto.lines.map((l) => `${byLine.get(l.lineId)?.drugId}|${l.batchNo}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('Le même lot apparaît deux fois dans la livraison');
    const t = today();
    const warnings: string[] = [];
    const perLine = new Map<string, number>();
    const plan: { l: ReceiveOrderDto['lines'][number]; line: OrderFull['purchaseOrderLines'][number]; expiry: Date; existing: { id: string } | null; cost: number }[] = [];
    for (const l of dto.lines) {
      const line = byLine.get(l.lineId);
      if (!line) throw new BadRequestException('Cette ligne n\'appartient pas à la commande');
      const already = perLine.get(line.id) ?? 0;
      const remaining = line.qtyOrdered - line.qtyReceived - already;
      if (l.quantity > remaining) {
        throw new BadRequestException(`${line.drug.name} : ${l.quantity} reçus mais il reste ${Math.max(remaining, 0)} à recevoir sur la commande (un surplus se réceptionne sans bon de commande)`);
      }
      perLine.set(line.id, already + l.quantity);
      const expiry = new Date(`${l.expiryDate}T00:00:00.000Z`);
      if (expiry <= t) throw new BadRequestException(`${line.drug.name}, lot ${l.batchNo} : déjà périmé (${frDay(expiry)}), réception refusée`);
      if (expiry < new Date(t.getTime() + 180 * 86_400_000)) warnings.push(`${line.drug.name}, lot ${l.batchNo} : expire dans moins de 6 mois (${frDay(expiry)})`);
      const existing = await this.prisma.stockBatch.findFirst({ where: { facilityId: f, drugId: line.drugId, batchNo: l.batchNo } });
      if (existing && day(existing.expiryDate) !== l.expiryDate) {
        throw new BadRequestException(`${line.drug.name}, lot ${l.batchNo} : déjà en stock avec la péremption ${frDay(existing.expiryDate)}, vérifiez la boîte`);
      }
      const cost = l.unitCost ?? num(line.unitCost);
      if (num(line.unitCost) > 0 && Math.abs(cost - num(line.unitCost)) / num(line.unitCost) > 0.1) {
        warnings.push(`${line.drug.name} : prix facturé ${ar(cost)} au lieu de ${ar(num(line.unitCost))} prévus (écart de plus de 10 %)`);
      }
      plan.push({ l, line, expiry, existing, cost });
    }
    const received = await this.prisma.withAudit(async (tx) => {
      await tx.$queryRaw`SELECT id FROM purchase_orders WHERE id = ${id}::uuid FOR UPDATE`;
      const out = [];
      for (const p of plan) {
        const batch = p.existing ?? await tx.stockBatch.create({
          data: { facilityId: f, drugId: p.line.drugId, batchNo: p.l.batchNo, expiryDate: p.expiry, unitCost: p.cost, supplierId: po.supplierId, poLineId: p.line.id },
        });
        await tx.stockMovement.create({
          data: {
            batchId: batch.id, movementType: 'receipt', quantity: p.l.quantity, referenceType: 'purchase_order_line', referenceId: p.line.id,
            reason: `${dto.deliveryNote} — ${po.orderNo}`, performedBy: user.id,
          },
        });
        await tx.purchaseOrderLine.update({ where: { id: p.line.id }, data: { qtyReceived: { increment: p.l.quantity } } });
        out.push({ drug: p.line.drug.code, batchNo: p.l.batchNo, expiryDate: p.l.expiryDate, quantity: p.l.quantity, newBatch: !p.existing });
      }
      const lines = await tx.purchaseOrderLine.findMany({ where: { purchaseOrderId: id } });
      const complete = lines.every((l) => l.qtyReceived >= l.qtyOrdered);
      await tx.purchaseOrder.update({ where: { id }, data: { status: complete ? 'received' : 'partially_received' } });
      return out;
    });
    return { received, warnings, order: await this.findOne(id, user) };
  }

  /** Clôturer une commande reçue en partie : le reste ne sera pas livré. */
  async close(id: string, reason: string, user: AuthUser) {
    const po = await this.load(id, await facilityOf(this.prisma, user));
    if (po.status !== 'partially_received') throw new ConflictException(`Seule une commande reçue en partie se clôture (statut : ${PO_STATUS_FR[po.status]})`);
    const left = po.purchaseOrderLines.filter((l) => l.qtyReceived < l.qtyOrdered).map((l) => `${l.drug.name} : ${l.qtyOrdered - l.qtyReceived}`);
    await this.prisma.withAudit((tx) => tx.purchaseOrder.update({
      where: { id }, data: { status: 'received', notes: this.appendNote(po.notes, `Clôturée le ${frDay(new Date())} sans le reste (${left.join(', ')}) : ${reason}`) },
    }));
    return this.findOne(id, user);
  }

  async cancel(id: string, reason: string, user: AuthUser) {
    const po = await this.load(id, await facilityOf(this.prisma, user));
    if (!['draft', 'sent'].includes(po.status)) {
      throw new ConflictException(po.status === 'partially_received' ? 'Une partie est déjà reçue : clôturez la commande au lieu de l\'annuler' : `Commande ${PO_STATUS_FR[po.status].toLowerCase()}`);
    }
    await this.prisma.withAudit(async (tx) => {
      await tx.purchaseOrder.update({ where: { id }, data: { status: 'cancelled', notes: this.appendNote(po.notes, `Annulée le ${frDay(new Date())} : ${reason}`) } });
      await tx.notification.updateMany({ where: { relatedType: 'purchase_order', relatedId: id, status: 'queued' }, data: { status: 'cancelled', errorMessage: 'Commande annulée' } });
    });
    return this.findOne(id, user);
  }

  // ---------------- Outils ----------------

  private async load(id: string, facilityId: string): Promise<OrderFull> {
    const po = await this.prisma.purchaseOrder.findFirst({
      where: { id, facilityId },
      include: { supplier: true, createdByUser: true, approvedByUser: true, purchaseOrderLines: { include: { drug: true }, orderBy: { drug: { name: 'asc' } } } },
    });
    if (!po) throw new NotFoundException('Commande introuvable');
    return po;
  }

  private async resolveLines(lines: { drugId: string; quantity: number; unitCost?: number }[], facilityId: string) {
    const ids = lines.map((l) => l.drugId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Le même médicament apparaît deux fois : regroupez les quantités');
    const out: { drugId: string; quantity: number; unitCost: number; warning?: string }[] = [];
    for (const l of lines) {
      const drug = await this.prisma.drug.findFirst({ where: { id: l.drugId, isActive: true } });
      if (!drug) throw new BadRequestException('Médicament introuvable ou retiré du catalogue');
      let cost = l.unitCost;
      let warning: string | undefined;
      if (cost === undefined) {
        const last = await this.prisma.purchaseOrderLine.findFirst({ where: { drugId: drug.id, purchaseOrder: { facilityId, status: { not: 'cancelled' } } }, orderBy: { purchaseOrder: { createdAt: 'desc' } } })
          ?? await this.prisma.stockBatch.findFirst({ where: { drugId: drug.id, facilityId }, orderBy: { receivedAt: 'desc' } });
        cost = last ? num(last.unitCost) : 0;
        if (!last) warning = `${drug.name} : aucun prix d'achat connu, indiquez unitCost`;
      }
      if (cost > num(drug.unitPrice) && num(drug.unitPrice) > 0) warning = `${drug.name} : prix d'achat (${ar(cost)}) supérieur au prix de vente (${ar(num(drug.unitPrice))})`;
      out.push({ drugId: drug.id, quantity: l.quantity, unitCost: cost, warning });
    }
    return out;
  }

  private total(lines: { quantity: number; unitCost: number }[]) {
    return r2(lines.reduce((s, l) => s + l.quantity * l.unitCost, 0));
  }

  private isLate(po: { status: string; expectedAt: Date | null }) {
    return ['sent', 'partially_received'].includes(po.status) && !!po.expectedAt && po.expectedAt < today();
  }

  private appendNote(notes: string | null, add: string) {
    return [notes, add].filter(Boolean).join('\n').slice(0, 4000);
  }

  private async detail(po: OrderFull) {
    const threshold = await numSetting(this.prisma, po.facilityId, 'procurement.approval_threshold', 1_000_000);
    const moves = await this.prisma.stockMovement.findMany({
      where: { referenceType: 'purchase_order_line', referenceId: { in: po.purchaseOrderLines.map((l) => l.id) } },
      include: { batch: true, performedByUser: true }, orderBy: { performedAt: 'asc' },
    });
    const receivedAmount = po.purchaseOrderLines.reduce((s, l) => s + l.qtyReceived * num(l.unitCost), 0);
    return {
      id: po.id, orderNo: po.orderNo, status: po.status, statusLabel: PO_STATUS_FR[po.status],
      supplier: { id: po.supplier.id, code: po.supplier.code, name: po.supplier.name, email: po.supplier.email, phone: po.supplier.phone, leadTimeDays: po.supplier.leadTimeDays },
      supplierReference: po.supplierReference, notes: po.notes,
      orderedAt: po.orderedAt, expectedAt: po.expectedAt, late: this.isLate(po),
      totalAmount: num(po.totalAmount), receivedAmount: r2(receivedAmount),
      approval: {
        required: num(po.totalAmount) >= threshold, threshold, approvedBy: po.approvedByUser?.email ?? null, approvedAt: po.approvedAt,
      },
      createdBy: po.createdByUser?.email ?? null, createdAt: po.createdAt,
      lines: po.purchaseOrderLines.map((l) => ({
        id: l.id, drug: { id: l.drug.id, code: l.drug.code, name: l.drug.name, unit: l.drug.dispensingUnit },
        ordered: l.qtyOrdered, received: l.qtyReceived, remaining: Math.max(l.qtyOrdered - l.qtyReceived, 0),
        unitCost: num(l.unitCost), amount: r2(l.qtyOrdered * num(l.unitCost)),
      })),
      deliveries: moves.map((m) => ({
        date: m.performedAt, deliveryNote: m.reason, drugLineId: m.referenceId, batchNo: m.batch.batchNo, expiryDate: m.batch.expiryDate,
        quantity: m.quantity, by: m.performedByUser?.email ?? null,
      })),
      actions: {
        edit: po.status === 'draft', approve: po.status === 'draft' && !po.approvedBy, send: po.status === 'draft',
        receive: ['sent', 'partially_received'].includes(po.status), close: po.status === 'partially_received', cancel: ['draft', 'sent'].includes(po.status),
      },
    };
  }
}
