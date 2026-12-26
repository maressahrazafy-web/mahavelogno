import { ForbiddenException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuthUser } from '../auth/auth.types.js';

export const num = (d: Prisma.Decimal | number | null | undefined) => (d == null ? 0 : Number(d));
export const r2 = (n: number) => Math.round(n * 100) / 100;
export const day = (d: Date) => d.toISOString().slice(0, 10);
export const frDay = (d: Date) => day(d).split('-').reverse().join('/');
export const ar = (n: number) => `${Math.round(n).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} Ar`;

/** Au moins une des permissions (les gardes globales exigent toutes celles déclarées). */
export function requireAny(user: AuthUser, perms: string[]) {
  if (!perms.some((p) => user.permissions.includes(p))) throw new ForbiddenException(`Accès refusé : permission ${perms.join(' ou ')} nécessaire`);
}

export async function facilityOf(prisma: PrismaService, user: AuthUser): Promise<string> {
  if (user.staffId) {
    const s = await prisma.staff.findFirst({ where: { id: user.staffId, isActive: true } });
    if (s) return s.facilityId;
  }
  const f = await prisma.facility.findFirst({ where: { isActive: true } });
  if (!f) throw new ForbiddenException('Aucun établissement actif');
  return f.id;
}

/** Réglage numérique (valeur de l'établissement, sinon générale, sinon défaut). */
export async function numSetting(prisma: PrismaService, facilityId: string, key: string, def: number): Promise<number> {
  const rows = await prisma.setting.findMany({ where: { key, OR: [{ facilityId }, { facilityId: null }] } });
  const v = (rows.find((r) => r.facilityId === facilityId) ?? rows[0])?.value;
  return typeof v === 'number' ? v : def;
}
