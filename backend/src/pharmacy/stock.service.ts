import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditService } from '../audit/audit.service.js';
import type { AuthUser } from '../auth/auth.types.js';
import type { Prisma } from '../generated/prisma/client.js';
import { available, dateIn, releaseExpiredReservations, todayDate, usable } from './stock-picker.js';
import type { AdjustBatchDto, QuarantineDto, ReceiptDto, StockQueryDto } from './dto.js';

const num = (d: Prisma.Decimal | null | undefined) => (d == null ? 0 : Number(d));
const day = (d: Date) => d.toISOString().slice(0, 10);
const frDay = (d: Date) => day(d).split('-').reverse().join('/');
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export const MOVEMENT_FR: Record<string, string> = {
  receipt: 'Réception fournisseur', dispensation: 'Délivrance patient', administration: 'Administration (service)', return_patient: 'Retour patient',
  return_supplier: 'Retour fournisseur', transfer_in: 'Transfert entrant', transfer_out: 'Transfert sortant', expired_destruction: 'Destruction de périmés',
  loss: 'Perte ou casse', inventory_adjustment: 'Écart d\'inventaire',
};
const STATUS_FR: Record<string, string> = { rupture: 'Rupture', sous_seuil: 'Sous le seuil', ok: 'Normal' };

@Injectable()
export class StockService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  /** État du stock par médicament (lots utilisables seulement : ni périmés, ni bloqués). */
  async overview(q: StockQueryDto, user: AuthUser) {
    const facilityId = await this.facilityOf(user);
    await releaseExpiredReservations(this.prisma);
    const s = q.q ? norm(q.q) : null;
    const drugs = (await this.prisma.drug.findMany({
      where: { isActive: true },
      include: { stockBatches: { where: { facilityId } } },
      orderBy: { name: 'asc' },
    })).filter((d) => !s || [d.code, d.name, d.dci].some((x) => norm(x).includes(s)));
    const in90 = dateIn(90);
    const rows = drugs.map((d) => {
      const ok = d.stockBatches.filter(usable);
      const onHand = ok.reduce((t, b) => t + b.qtyOnHand, 0);
      const reserved = ok.reduce((t, b) => t + b.qtyReserved, 0);
      const avail = onHand - reserved;
      const expired = d.stockBatches.filter((b) => b.qtyOnHand > 0 && !usable(b) && !b.isQuarantined).reduce((t, b) => t + b.qtyOnHand, 0);
      const quarantined = d.stockBatches.filter((b) => b.isQuarantined).reduce((t, b) => t + b.qtyOnHand, 0);
      const next = ok.filter((b) => b.qtyOnHand > 0).map((b) => b.expiryDate).sort((a, b) => +a - +b)[0] ?? null;
      const status = avail <= 0 ? 'rupture' : avail <= d.reorderLevel ? 'sous_seuil' : 'ok';
      return {
        drugId: d.id, code: d.code, name: d.name, dci: d.dci, form: d.form, unit: d.dispensingUnit,
        isCritical: d.isCritical, requiresPrescription: d.requiresPrescription, unitPrice: num(d.unitPrice),
        onHand, reserved, available: avail, reorderLevel: d.reorderLevel, status, statusLabel: STATUS_FR[status],
        nextExpiry: next, expiringSoon: !!next && next <= in90,
        expiredQty: expired, quarantinedQty: quarantined,
        batches: d.stockBatches.filter((b) => b.qtyOnHand > 0).length,
        stockValue: d.stockBatches.reduce((t, b) => t + b.qtyOnHand * num(b.unitCost), 0),
      };
    });
    const filtered = rows.filter((r) =>
      q.filter === 'out' ? r.status === 'rupture'
      : q.filter === 'low' ? r.status === 'sous_seuil'
      : q.filter === 'alert' ? r.status !== 'ok'
      : q.filter === 'expiring' ? r.expiringSoon || r.expiredQty > 0
      : true);
    const rank = { rupture: 0, sous_seuil: 1, ok: 2 } as Record<string, number>;
    if (q.filter && q.filter !== 'all') filtered.sort((a, b) => rank[a.status] - rank[b.status] || Number(b.isCritical) - Number(a.isCritical));
    return {
      summary: {
        drugs: rows.length,
        outOfStock: rows.filter((r) => r.status === 'rupture').length,
        belowReorder: rows.filter((r) => r.status === 'sous_seuil').length,
        criticalOut: rows.filter((r) => r.status === 'rupture' && r.isCritical).map((r) => r.code),
        stockValue: rows.reduce((t, r) => t + r.stockValue, 0),
      },
      data: filtered,
    };
  }

  /** Alertes : rupture, sous le seuil, lots périmés ou qui expirent dans 90 jours. */
  async alerts(user: AuthUser) {
    const { data } = await this.overview({}, user);
    const facilityId = await this.facilityOf(user);
    const batches = await this.prisma.stockBatch.findMany({
      where: { facilityId, qtyOnHand: { gt: 0 }, expiryDate: { lte: dateIn(90) } }, include: { drug: true }, orderBy: { expiryDate: 'asc' },
    });
    const today = todayDate();
    return [
      ...data.filter((r) => r.status !== 'ok').map((r) => ({
        type: r.status, level: r.status === 'rupture' || r.isCritical ? 'danger' : 'warning',
        drugId: r.drugId, code: r.code,
        message: r.status === 'rupture'
          ? `${r.name} : RUPTURE${r.isCritical ? ' (médicament essentiel)' : ''}`
          : `${r.name} : ${r.available} ${r.unit}(s) disponible(s), seuil de commande ${r.reorderLevel}`,
      })),
      ...batches.map((b) => {
        const expired = b.expiryDate <= today;
        return {
          type: expired ? 'perime' : 'peremption_proche', level: expired ? 'danger' : 'warning', drugId: b.drugId, code: b.drug.code, batchId: b.id,
          message: expired
            ? `${b.drug.name}, lot ${b.batchNo} : PÉRIMÉ depuis le ${frDay(b.expiryDate)} (${b.qtyOnHand} à détruire)`
            : `${b.drug.name}, lot ${b.batchNo} : expire le ${frDay(b.expiryDate)} (${b.qtyOnHand} en stock)`,
        };
      }),
    ].sort((a, b) => (a.level === b.level ? 0 : a.level === 'danger' ? -1 : 1));
  }

  /** Lots d'un médicament (ordre de sortie) et derniers mouvements. */
  async drugBatches(drugId: string, user: AuthUser) {
    const facilityId = await this.facilityOf(user);
    const drug = await this.prisma.drug.findUnique({ where: { id: drugId } });
    if (!drug) throw new NotFoundException('Médicament introuvable');
    const batches = await this.prisma.stockBatch.findMany({
      where: { facilityId, drugId }, include: { supplier: true }, orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }],
    });
    const movements = await this.prisma.stockMovement.findMany({
      where: { batch: { facilityId, drugId } }, include: { batch: true, performedByUser: true }, orderBy: { performedAt: 'desc' }, take: 50,
    });
    let order = 0;
    return {
      drug: { id: drug.id, code: drug.code, name: drug.name, dci: drug.dci, unit: drug.dispensingUnit, reorderLevel: drug.reorderLevel },
      batches: batches.map((b) => {
        const state = b.isQuarantined ? 'Bloqué' : b.expiryDate <= todayDate() ? 'Périmé' : b.qtyOnHand === 0 ? 'Épuisé' : 'Utilisable';
        return {
          id: b.id, batchNo: b.batchNo, expiryDate: b.expiryDate, onHand: b.qtyOnHand, reserved: b.qtyReserved, available: available(b),
          unitCost: num(b.unitCost), supplier: b.supplier?.name ?? null, receivedAt: b.receivedAt, isQuarantined: b.isQuarantined, state,
          fefoOrder: state === 'Utilisable' && available(b) > 0 ? ++order : null,
        };
      }),
      movements: movements.map((m) => ({
        id: m.id, date: m.performedAt, type: m.movementType, typeLabel: MOVEMENT_FR[m.movementType], quantity: m.quantity,
        batchNo: m.batch.batchNo, reason: m.reason, by: m.performedByUser?.email ?? null, referenceType: m.referenceType, referenceId: m.referenceId,
      })),
    };
  }

  /** Réception d'une livraison fournisseur (sans bon de commande) : création ou complément de lots. */
  async receipt(dto: ReceiptDto, user: AuthUser) {
    const facilityId = await this.facilityOf(user);
    if (dto.supplierId && !(await this.prisma.supplier.findFirst({ where: { id: dto.supplierId, isActive: true } }))) {
      throw new BadRequestException('Fournisseur introuvable (voir GET /pharmacy/suppliers)');
    }
    const keys = dto.lines.map((l) => `${l.drugId}|${l.batchNo}`);
    if (new Set(keys).size !== keys.length) throw new BadRequestException('Le même lot apparaît deux fois dans la livraison');
    const today = todayDate();
    const warnings: string[] = [];
    const plan: { l: ReceiptDto['lines'][number]; drug: { id: string; code: string; name: string }; expiry: Date; existing: { id: string } | null }[] = [];
    for (const l of dto.lines) {
      const drug = await this.prisma.drug.findFirst({ where: { id: l.drugId, isActive: true } });
      if (!drug) throw new BadRequestException('Médicament introuvable');
      const expiry = new Date(`${l.expiryDate}T00:00:00.000Z`);
      if (expiry <= today) throw new BadRequestException(`${drug.name}, lot ${l.batchNo} : déjà périmé (${frDay(expiry)}), réception refusée`);
      if (expiry < dateIn(180)) warnings.push(`${drug.name}, lot ${l.batchNo} : expire dans moins de 6 mois (${frDay(expiry)})`);
      const existing = await this.prisma.stockBatch.findFirst({ where: { facilityId, drugId: drug.id, batchNo: l.batchNo } });
      if (existing && day(existing.expiryDate) !== l.expiryDate) {
        throw new BadRequestException(`${drug.name}, lot ${l.batchNo} : déjà en stock avec la péremption ${frDay(existing.expiryDate)}, vérifiez la boîte`);
      }
      plan.push({ l, drug, expiry, existing });
    }
    const out = await this.prisma.withAudit(async (tx) => {
      const res = [];
      for (const p of plan) {
        const batch = p.existing ?? await tx.stockBatch.create({
          data: { facilityId, drugId: p.drug.id, batchNo: p.l.batchNo, expiryDate: p.expiry, unitCost: p.l.unitCost, supplierId: dto.supplierId ?? null },
        });
        await tx.stockMovement.create({
          data: { batchId: batch.id, movementType: 'receipt', quantity: p.l.quantity, referenceType: 'receipt', reason: dto.reference ?? 'Réception sans bon de commande', performedBy: user.id },
        });
        const after = await tx.stockBatch.findUniqueOrThrow({ where: { id: batch.id } });
        res.push({ batchId: batch.id, drug: p.drug.code, batchNo: p.l.batchNo, expiryDate: p.l.expiryDate, received: p.l.quantity, onHand: after.qtyOnHand, newBatch: !p.existing });
      }
      return res;
    });
    return { received: out, warnings };
  }

  /** Sortie exceptionnelle ou écart d'inventaire sur un lot (tracé dans les mouvements). */
  async adjust(batchId: string, dto: AdjustBatchDto, user: AuthUser) {
    const facilityId = await this.facilityOf(user);
    const b = await this.prisma.stockBatch.findFirst({ where: { id: batchId, facilityId }, include: { drug: true } });
    if (!b) throw new NotFoundException('Lot introuvable');
    if (dto.type !== 'inventory_adjustment' && dto.quantity > 0) throw new BadRequestException('Une perte, une destruction ou un retour fournisseur est une sortie : quantité négative');
    if (dto.type === 'expired_destruction' && b.expiryDate > todayDate() && !b.isQuarantined) {
      throw new BadRequestException(`Le lot ${b.batchNo} n'est ni périmé ni bloqué : utilisez « loss » pour une perte`);
    }
    if (b.qtyOnHand + dto.quantity < 0) throw new BadRequestException(`Le lot ${b.batchNo} ne contient que ${b.qtyOnHand} ${b.drug.dispensingUnit}(s)`);
    if (b.qtyOnHand + dto.quantity < b.qtyReserved) {
      throw new ConflictException(`${b.qtyReserved} ${b.drug.dispensingUnit}(s) de ce lot sont mis de côté pour des délivrances préparées : annulez-les d'abord`);
    }
    await this.prisma.withAudit((tx) => tx.stockMovement.create({
      data: { batchId, movementType: dto.type, quantity: dto.quantity, referenceType: 'adjustment', reason: dto.reason, performedBy: user.id },
    }));
    return this.drugBatches(b.drugId, user);
  }

  /** Bloquer (rappel de lot, doute qualité) ou débloquer un lot. */
  async quarantine(batchId: string, dto: QuarantineDto, user: AuthUser) {
    const facilityId = await this.facilityOf(user);
    const b = await this.prisma.stockBatch.findFirst({
      where: { id: batchId, facilityId }, include: { stockReservations: { where: { status: 'active' }, include: { dispensationLine: { include: { dispensation: true } } } } },
    });
    if (!b) throw new NotFoundException('Lot introuvable');
    if (b.isQuarantined === dto.quarantined) throw new ConflictException(`Le lot ${b.batchNo} est déjà ${dto.quarantined ? 'bloqué' : 'débloqué'}`);
    await this.prisma.withAudit((tx) => tx.stockBatch.update({ where: { id: batchId }, data: { isQuarantined: dto.quarantined } }));
    await this.audit.log({ action: 'update', entity: 'stock_batches', entityId: batchId, purpose: `${dto.quarantined ? 'Blocage' : 'Déblocage'} : ${dto.reason}` });
    const affected = [...new Set(b.stockReservations.map((r) => r.dispensationLine?.dispensation.dispensationNo).filter(Boolean))];
    return {
      ...(await this.drugBatches(b.drugId, user)),
      warning: dto.quarantined && affected.length
        ? `Délivrances préparées avec ce lot, à annuler puis préparer à nouveau : ${affected.join(', ')}`
        : null,
    };
  }

  async suppliers() {
    const rows = await this.prisma.supplier.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } });
    return rows.map((s) => ({ id: s.id, code: s.code, name: s.name, phone: s.phone, contact: s.contact }));
  }

  private async facilityOf(user: AuthUser): Promise<string> {
    if (!user.staffId) throw new ForbiddenException('Votre compte n\'est pas rattaché à une fiche du personnel');
    const s = await this.prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (!s) throw new ForbiddenException('Fiche du personnel inactive');
    return s.facilityId;
  }
}
