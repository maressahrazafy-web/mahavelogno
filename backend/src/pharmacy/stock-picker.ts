import { ConflictException } from '@nestjs/common';
import type { Tx } from '../prisma/prisma.service.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import { addDays, localDate } from '../common/time.js';
import type { StockBatch } from '../generated/prisma/client.js';

/** Date du jour à Madagascar, au format des colonnes DATE (minuit UTC). */
export const todayDate = () => new Date(`${localDate()}T00:00:00.000Z`);
export const dateIn = (days: number) => new Date(`${addDays(localDate(), days)}T00:00:00.000Z`);
export const sqlDay = (d: Date) => d.toISOString().slice(0, 10);

/** Un lot utilisable : non bloqué, non périmé. */
export const usable = (b: Pick<StockBatch, 'isQuarantined' | 'expiryDate'>) => !b.isQuarantined && b.expiryDate > todayDate();
export const available = (b: Pick<StockBatch, 'qtyOnHand' | 'qtyReserved'>) => b.qtyOnHand - b.qtyReserved;

export interface Pick_ { batch: StockBatch; take: number }

/**
 * Choix des lots pour une quantité : le lot qui expire le premier sort en premier (FEFO).
 * Dans une transaction, les lots sont verrouillés (FOR UPDATE) : deux délivrances
 * simultanées ne peuvent pas prendre les mêmes boîtes.
 */
export async function pickBatches(
  db: Tx | PrismaService,
  facilityId: string,
  drug: { id: string; name: string; dispensingUnit: string },
  qty: number,
  opts: { batchId?: string; lock?: boolean } = {},
): Promise<Pick_[]> {
  const today = sqlDay(todayDate());
  if (opts.lock) {
    await db.$queryRaw`SELECT id FROM stock_batches
      WHERE facility_id = ${facilityId}::uuid AND drug_id = ${drug.id}::uuid
      ORDER BY expiry_date, received_at FOR UPDATE`;
  }
  if (opts.batchId) {
    const b = await db.stockBatch.findFirst({ where: { id: opts.batchId, facilityId } });
    if (!b || b.drugId !== drug.id) throw new ConflictException(`Ce lot ne correspond pas à ${drug.name}`);
    if (b.isQuarantined) throw new ConflictException(`Le lot ${b.batchNo} est bloqué (quarantaine)`);
    if (b.expiryDate <= todayDate()) throw new ConflictException(`Le lot ${b.batchNo} est périmé`);
    if (available(b) < qty) throw new ConflictException(`Lot ${b.batchNo} : ${available(b)} ${drug.dispensingUnit}(s) disponible(s), ${qty} demandé(s)`);
    return [{ batch: b, take: qty }];
  }
  const batches = await db.stockBatch.findMany({
    where: { facilityId, drugId: drug.id, isQuarantined: false, expiryDate: { gt: new Date(`${today}T00:00:00.000Z`) } },
    orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }],
  });
  const out: Pick_[] = [];
  let left = qty;
  for (const b of batches) {
    const a = available(b);
    if (a <= 0) continue;
    const take = Math.min(a, left);
    out.push({ batch: b, take });
    left -= take;
    if (!left) break;
  }
  if (left > 0) {
    const total = qty - left;
    throw new ConflictException({
      code: 'INSUFFICIENT_STOCK',
      message: `Stock insuffisant pour ${drug.name} : ${total} ${drug.dispensingUnit}(s) disponible(s), ${qty} demandé(s)`,
      available: total,
    });
  }
  return out;
}

/** Quantité disponible d'un médicament (lots utilisables). */
export async function availableQty(db: Tx | PrismaService, facilityId: string, drugId: string): Promise<number> {
  const batches = await db.stockBatch.findMany({ where: { facilityId, drugId, isQuarantined: false, expiryDate: { gt: todayDate() } } });
  return batches.reduce((s, b) => s + Math.max(0, available(b)), 0);
}

/** Les mises de côté dont le délai est dépassé sont libérées (le stock redevient disponible). */
export async function releaseExpiredReservations(db: Tx | PrismaService) {
  await db.stockReservation.updateMany({ where: { status: 'active', expiresAt: { lt: new Date() } }, data: { status: 'expired', closedAt: new Date() } });
}
