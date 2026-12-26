import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { paginate, type PaginationQueryDto } from '../common/pagination.js';
import { localDate } from '../common/time.js';
import type { AuthUser } from '../auth/auth.types.js';
import { toXlsx } from '../reports/spreadsheet.js';
import { ar, day, facilityOf, frDay, num, numSetting, r2, requireAny } from './common.js';
import type { CountsDto, StartInventoryDto, ValidateInventoryDto } from './dto.js';

const STATUS_FR: Record<string, string> = { in_progress: 'En cours de comptage', validated: 'Validé', cancelled: 'Annulé' };

type InvFull = Prisma.InventoryGetPayload<{
  include: { startedByUser: true; validatedByUser: true; inventoryLines: { include: { batch: { include: { drug: true } }; countedByUser: true } } };
}>;

/**
 * Inventaire physique du stock :
 *  1. ouverture : la liste des lots présents est figée (tout le stock ou quelques médicaments) ;
 *  2. comptage : saisie des quantités trouvées sur les étagères (en plusieurs fois, à plusieurs) ;
 *  3. validation : chaque écart devient un mouvement « écart d'inventaire », expliqué.
 * L'écart est calculé au moment du comptage (stock du lot à cet instant) : les délivrances
 * continuent pendant l'inventaire sans fausser le résultat.
 */
@Injectable()
export class InventoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async start(dto: StartInventoryDto, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const open = await this.prisma.inventory.findFirst({ where: { facilityId: f, status: 'in_progress' } });
    if (open) throw new ConflictException(`L'inventaire ${open.inventoryNo} est déjà en cours : terminez-le ou annulez-le`);
    if (dto.drugIds?.length) {
      const n = await this.prisma.drug.count({ where: { id: { in: dto.drugIds } } });
      if (n !== new Set(dto.drugIds).size) throw new BadRequestException('Un des médicaments est introuvable');
    }
    const batches = await this.prisma.stockBatch.findMany({
      where: { facilityId: f, qtyOnHand: { gt: 0 }, ...(dto.drugIds?.length ? { drugId: { in: dto.drugIds } } : {}) },
      select: { id: true, qtyOnHand: true },
    });
    if (!batches.length) throw new ConflictException('Aucun lot en stock à compter');
    const id = await this.prisma.withAudit(async (tx) => {
      const [{ no }] = await tx.$queryRaw<{ no: string }[]>`SELECT next_document_no('INV') AS no`;
      const inv = await tx.inventory.create({
        data: {
          inventoryNo: no, facilityId: f, status: 'in_progress', startedBy: user.id,
          notes: [dto.drugIds?.length ? `Inventaire partiel (${dto.drugIds.length} médicament(s))` : 'Inventaire complet', dto.notes].filter(Boolean).join(' — '),
        },
      });
      await tx.inventoryLine.createMany({ data: batches.map((b) => ({ inventoryId: inv.id, batchId: b.id, expectedQty: b.qtyOnHand })) });
      return inv.id;
    });
    return this.findOne(id, user);
  }

  async list(q: PaginationQueryDto, user: AuthUser) {
    requireAny(user, ['pharmacy:inventory', 'procurement:approve']);
    const f = await facilityOf(this.prisma, user);
    const [rows, total] = await Promise.all([
      this.prisma.inventory.findMany({ where: { facilityId: f }, include: { startedByUser: true, validatedByUser: true, _count: { select: { inventoryLines: true } } }, orderBy: { startedAt: 'desc' }, skip: (q.page - 1) * q.pageSize, take: q.pageSize }),
      this.prisma.inventory.count({ where: { facilityId: f } }),
    ]);
    return paginate(rows.map((i) => ({
      id: i.id, inventoryNo: i.inventoryNo, status: i.status, statusLabel: STATUS_FR[i.status], lines: i._count.inventoryLines,
      startedAt: i.startedAt, startedBy: i.startedByUser?.email ?? null, validatedAt: i.validatedAt, validatedBy: i.validatedByUser?.email ?? null, notes: i.notes,
    })), total, q);
  }

  async findOne(id: string, user: AuthUser) {
    requireAny(user, ['pharmacy:inventory', 'procurement:approve']);
    const inv = await this.load(id, await facilityOf(this.prisma, user));
    const threshold = await numSetting(this.prisma, inv.facilityId, 'inventory.approval_threshold', 200_000);
    const lines = inv.inventoryLines.map((l) => this.line(l));
    const counted = lines.filter((l) => l.countedQty !== null);
    const gaps = counted.filter((l) => l.difference !== 0);
    const gain = r2(gaps.filter((l) => l.difference! > 0).reduce((s, l) => s + l.valueDifference!, 0));
    const loss = r2(gaps.filter((l) => l.difference! < 0).reduce((s, l) => s + l.valueDifference!, 0));
    return {
      id: inv.id, inventoryNo: inv.inventoryNo, status: inv.status, statusLabel: STATUS_FR[inv.status], notes: inv.notes,
      startedAt: inv.startedAt, startedBy: inv.startedByUser?.email ?? null, validatedAt: inv.validatedAt, validatedBy: inv.validatedByUser?.email ?? null,
      progress: { lines: lines.length, counted: counted.length, remaining: lines.length - counted.length, pct: lines.length ? Math.round((counted.length / lines.length) * 100) : 0 },
      discrepancies: {
        lines: gaps.length, gainValue: gain, lossValue: loss, netValue: r2(gain + loss), absoluteValue: r2(gain - loss),
        approvalThreshold: threshold, approvalRequired: r2(gain - loss) > threshold,
      },
      lines,
    };
  }

  /** Saisie des quantités comptées (en plusieurs fois possible ; un lot oublié dans la liste peut être ajouté). */
  async count(id: string, dto: CountsDto, user: AuthUser) {
    const f = await facilityOf(this.prisma, user);
    const inv = await this.load(id, f);
    if (inv.status !== 'in_progress') throw new ConflictException(`Inventaire ${STATUS_FR[inv.status].toLowerCase()} : comptage impossible`);
    const ids = dto.counts.map((c) => c.batchId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('Le même lot apparaît deux fois');
    const partialDrugs = inv.notes?.startsWith('Inventaire partiel') ? new Set(inv.inventoryLines.map((l) => l.batch.drugId)) : null;
    const added: string[] = [];
    await this.prisma.withAudit(async (tx) => {
      for (const c of dto.counts) {
        const batch = await tx.stockBatch.findFirst({ where: { id: c.batchId, facilityId: f }, include: { drug: true } });
        if (!batch) throw new BadRequestException('Lot introuvable dans le stock de l\'établissement');
        const line = inv.inventoryLines.find((l) => l.batchId === c.batchId);
        // Quantité attendue = stock du lot au moment du comptage
        const data = { countedQty: c.countedQty, expectedQty: batch.qtyOnHand, countedBy: user.id, countedAt: new Date(), note: c.note ?? line?.note ?? null };
        if (line) await tx.inventoryLine.update({ where: { id: line.id }, data });
        else {
          if (partialDrugs && !partialDrugs.has(batch.drugId)) throw new BadRequestException(`${batch.drug.name} ne fait pas partie de cet inventaire partiel`);
          await tx.inventoryLine.create({ data: { inventoryId: id, batchId: batch.id, ...data } });
          added.push(`${batch.drug.name}, lot ${batch.batchNo}`);
        }
      }
    });
    return { ...(await this.findOne(id, user)), added };
  }

  async validate(id: string, dto: ValidateInventoryDto, user: AuthUser) {
    requireAny(user, ['pharmacy:inventory', 'procurement:approve']);
    const f = await facilityOf(this.prisma, user);
    const inv = await this.load(id, f);
    if (inv.status !== 'in_progress') throw new ConflictException(`Inventaire ${STATUS_FR[inv.status].toLowerCase()}`);
    const uncounted = inv.inventoryLines.filter((l) => l.countedQty === null);
    if (uncounted.length && !dto.uncountedAsExpected) {
      throw new ConflictException(`${uncounted.length} lot(s) pas encore compté(s) : comptez-les, ou validez avec uncountedAsExpected : true (considérés comme justes)`);
    }
    const summary = await this.findOne(id, user);
    if (summary.discrepancies.lines && (!dto.comment || dto.comment.length < 10)) {
      throw new BadRequestException(`${summary.discrepancies.lines} écart(s) : expliquez-les dans « comment » (10 caractères minimum)`);
    }
    if (summary.discrepancies.approvalRequired && !user.permissions.includes('procurement:approve')) {
      throw new ForbiddenException(`Écarts de ${ar(summary.discrepancies.absoluteValue)} : la validation du responsable financier est obligatoire au-delà de ${ar(summary.discrepancies.approvalThreshold)}`);
    }
    const adjustments = await this.prisma.withAudit(async (tx) => {
      const done = [];
      for (const l of inv.inventoryLines) {
        if (l.countedQty === null) continue;
        const diff = l.countedQty - l.expectedQty;
        if (!diff) continue;
        const [b] = await tx.$queryRaw<{ qty_on_hand: number; qty_reserved: number }[]>`SELECT qty_on_hand, qty_reserved FROM stock_batches WHERE id = ${l.batchId}::uuid FOR UPDATE`;
        if (b.qty_on_hand + diff < 0) throw new ConflictException(`${l.batch.drug.name}, lot ${l.batch.batchNo} : le stock a changé depuis le comptage, recomptez ce lot`);
        if (b.qty_on_hand + diff < b.qty_reserved) {
          throw new ConflictException(`${l.batch.drug.name}, lot ${l.batch.batchNo} : ${b.qty_reserved} mis de côté pour des délivrances préparées, plus que le stock compté ; annulez-les d'abord`);
        }
        await tx.stockMovement.create({
          data: {
            batchId: l.batchId, movementType: 'inventory_adjustment', quantity: diff, referenceType: 'inventory_line', referenceId: l.id,
            reason: `${inv.inventoryNo} : ${l.note ?? dto.comment ?? 'écart d\'inventaire'}`.slice(0, 255), performedBy: user.id,
          },
        });
        done.push({ drug: l.batch.drug.code, batchNo: l.batch.batchNo, difference: diff });
      }
      await tx.inventory.update({
        where: { id },
        data: { status: 'validated', validatedBy: user.id, validatedAt: new Date(), notes: [inv.notes, dto.comment].filter(Boolean).join(' — ').slice(0, 2000) },
      });
      return done;
    });
    return { adjustments, inventory: await this.findOne(id, user) };
  }

  async cancel(id: string, reason: string, user: AuthUser) {
    const inv = await this.load(id, await facilityOf(this.prisma, user));
    if (inv.status !== 'in_progress') throw new ConflictException(`Inventaire ${STATUS_FR[inv.status].toLowerCase()}`);
    await this.prisma.withAudit((tx) => tx.inventory.update({ where: { id }, data: { status: 'cancelled', notes: [inv.notes, `Annulé : ${reason}`].filter(Boolean).join(' — ') } }));
    return this.findOne(id, user);
  }

  /** Feuille de comptage Excel (à imprimer) ; « à l'aveugle » par défaut : sans la quantité attendue. */
  async sheet(id: string, blind: boolean, user: AuthUser) {
    const inv = await this.load(id, await facilityOf(this.prisma, user));
    if (!blind && inv.status === 'in_progress' && !user.permissions.includes('procurement:approve') && !user.permissions.includes('pharmacy:stock_manage')) {
      throw new ForbiddenException('La feuille avec les quantités attendues est réservée au responsable du stock');
    }
    const rows = inv.inventoryLines.map((l) => this.line(l)).sort((a, b) => a.drug.localeCompare(b.drug) || a.expiryDate.localeCompare(b.expiryDate));
    const columns = [
      { key: 'drug', header: 'Médicament', width: 34 }, { key: 'code', header: 'Code', width: 10 }, { key: 'batchNo', header: 'Lot', width: 16 },
      { key: 'expiry', header: 'Péremption', width: 12 }, { key: 'unit', header: 'Unité', width: 10 },
      ...(blind ? [] : [{ key: 'expectedQty', header: 'Attendu', width: 10, kind: 'int' as const }]),
      { key: 'countedQty', header: 'Compté', width: 10, kind: 'int' as const },
      ...(blind ? [] : [{ key: 'difference', header: 'Écart', width: 9, kind: 'int' as const }, { key: 'valueDifference', header: 'Valeur de l\'écart', width: 14, kind: 'money' as const }]),
      { key: 'note', header: 'Remarque', width: 30 },
    ];
    const body = await toXlsx([{
      name: 'Comptage', columns,
      rows: rows.map((r) => ({ ...r, expiry: frDay(new Date(`${r.expiryDate}T00:00:00.000Z`)), countedQty: blind && inv.status === 'in_progress' ? null : r.countedQty })),
    }], `${inv.inventoryNo} — feuille de comptage du ${frDay(inv.startedAt)}${blind ? ' (à l\'aveugle)' : ''}`);
    return { filename: `${inv.inventoryNo}_comptage${blind ? '' : '_avec_attendus'}.xlsx`, body };
  }

  private async load(id: string, facilityId: string): Promise<InvFull> {
    const inv = await this.prisma.inventory.findFirst({
      where: { id, facilityId },
      include: { startedByUser: true, validatedByUser: true, inventoryLines: { include: { batch: { include: { drug: true } }, countedByUser: true } } },
    });
    if (!inv) throw new NotFoundException('Inventaire introuvable');
    return inv;
  }

  private line(l: InvFull['inventoryLines'][number]) {
    const diff = l.countedQty === null ? null : l.countedQty - l.expectedQty;
    const expired = day(l.batch.expiryDate) <= localDate();
    return {
      lineId: l.id, batchId: l.batchId, drugId: l.batch.drugId, drug: l.batch.drug.name, code: l.batch.drug.code, unit: l.batch.drug.dispensingUnit,
      batchNo: l.batch.batchNo, expiryDate: day(l.batch.expiryDate), expired, quarantined: l.batch.isQuarantined,
      expectedQty: l.expectedQty, countedQty: l.countedQty, difference: diff,
      unitCost: num(l.batch.unitCost), valueDifference: diff === null ? null : r2(diff * num(l.batch.unitCost)),
      note: l.note, countedBy: l.countedByUser?.email ?? null, countedAt: l.countedAt,
    };
  }
}
