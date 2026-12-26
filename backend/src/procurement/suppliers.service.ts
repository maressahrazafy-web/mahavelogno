import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import { facilityOf, num, r2, requireAny } from './common.js';
import type { SupplierDto, UpdateSupplierDto } from './dto.js';

/** Fournisseurs : fiche, délai habituel, ponctualité mesurée sur les commandes reçues. */
@Injectable()
export class SuppliersService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: AuthUser, all = false) {
    requireAny(user, ['pharmacy:order', 'procurement:approve', 'pharmacy:stock_manage']);
    const f = await facilityOf(this.prisma, user);
    const rows = await this.prisma.supplier.findMany({ where: all ? {} : { isActive: true }, orderBy: { name: 'asc' } });
    const stats = await this.prisma.$queryRaw<{ supplier_id: string; orders: number; open: number; amount_12m: number; avg_delay: number | null; last_order: Date | null }[]>`
      SELECT po.supplier_id, count(*)::int AS orders,
             count(*) FILTER (WHERE po.status IN ('sent', 'partially_received'))::int AS open,
             COALESCE(sum(po.total_amount) FILTER (WHERE po.status <> 'cancelled' AND po.created_at >= now() - interval '12 months'), 0)::float AS amount_12m,
             avg(EXTRACT(EPOCH FROM (d.first_delivery - po.ordered_at)) / 86400) FILTER (WHERE d.first_delivery IS NOT NULL)::float AS avg_delay,
             max(po.ordered_at) AS last_order
        FROM purchase_orders po
        LEFT JOIN LATERAL (
          SELECT min(m.performed_at) AS first_delivery FROM stock_movements m
           WHERE m.reference_type = 'purchase_order_line'
             AND m.reference_id IN (SELECT id FROM purchase_order_lines WHERE purchase_order_id = po.id)) d ON true
       WHERE po.facility_id = ${f}::uuid
       GROUP BY 1`;
    const by = new Map(stats.map((s) => [s.supplier_id, s]));
    return rows.map((s) => {
      const st = by.get(s.id);
      return {
        id: s.id, code: s.code, name: s.name, contact: s.contact, phone: s.phone, email: s.email, address: s.address, nif: s.nif, stat: s.stat,
        leadTimeDays: s.leadTimeDays, isActive: s.isActive,
        stats: {
          orders: st?.orders ?? 0, openOrders: st?.open ?? 0, amountLast12Months: r2(num(st?.amount_12m)), lastOrderAt: st?.last_order ?? null,
          averageDeliveryDays: st?.avg_delay != null ? Math.round(st.avg_delay * 10) / 10 : null,
        },
      };
    });
  }

  async create(dto: SupplierDto) {
    if (await this.prisma.supplier.findUnique({ where: { code: dto.code } })) throw new ConflictException(`Le code ${dto.code} est déjà utilisé`);
    const s = await this.prisma.withAudit((tx) => tx.supplier.create({ data: { ...dto, leadTimeDays: dto.leadTimeDays ?? 7 } }));
    return { id: s.id, code: s.code, name: s.name, leadTimeDays: s.leadTimeDays };
  }

  async update(id: string, dto: UpdateSupplierDto) {
    const s = await this.prisma.supplier.findUnique({ where: { id } });
    if (!s) throw new NotFoundException('Fournisseur introuvable');
    if (dto.isActive === false) {
      const open = await this.prisma.purchaseOrder.count({ where: { supplierId: id, status: { in: ['draft', 'sent', 'partially_received'] } } });
      if (open) throw new ConflictException(`${open} commande(s) en cours chez ce fournisseur : terminez-les avant de l'archiver`);
    }
    const u = await this.prisma.withAudit((tx) => tx.supplier.update({ where: { id }, data: { ...dto, updatedAt: new Date() } }));
    return { id: u.id, code: u.code, name: u.name, email: u.email, leadTimeDays: u.leadTimeDays, isActive: u.isActive };
  }
}
