import type { Prisma } from '../generated/prisma/client.js';

type Decimal = Prisma.Decimal;
const n = (d: Decimal | null | undefined) => (d == null ? null : Number(d));

export interface RangeRow {
  sex: string | null;
  ageMinDays: number;
  ageMaxDays: number;
  low: Decimal | null;
  high: Decimal | null;
  criticalLow: Decimal | null;
  criticalHigh: Decimal | null;
  referenceText: string | null;
}

export interface Reference {
  low: number | null;
  high: number | null;
  criticalLow: number | null;
  criticalHigh: number | null;
  text: string | null;
  /** Texte lisible : « 12 – 16 g/dL », « Négatif »… */
  label: string | null;
}

export const FLAG_FR: Record<string, string> = {
  normal: 'Normal', low: 'Bas', high: 'Élevé', critical_low: 'CRITIQUE (très bas)', critical_high: 'CRITIQUE (très élevé)', abnormal: 'Anormal',
};
export const CRITICAL_FLAGS = ['critical_low', 'critical_high'];

const fmt = (x: number) => x.toLocaleString('fr-FR', { maximumFractionDigits: 2 });

/** Âge en jours à une date (les normes dépendent de l'âge : nouveau-né, enfant, adulte). */
export function ageInDays(dob: Date, at: Date): number {
  return Math.floor((at.getTime() - dob.getTime()) / 86_400_000);
}

/**
 * Norme applicable au patient : celle de son sexe en priorité, sinon la norme
 * commune, dans sa tranche d'âge. Aucune norme -> null (pas d'alerte calculée).
 */
export function pickReference(ranges: RangeRow[], sex: string, ageDays: number, unit: string | null): Reference | null {
  const fits = ranges.filter((r) => ageDays >= r.ageMinDays && ageDays < r.ageMaxDays && (r.sex == null || r.sex === sex));
  const r = fits.find((x) => x.sex === sex) ?? fits[0];
  if (!r) return null;
  const low = n(r.low), high = n(r.high);
  let label: string | null = r.referenceText;
  if (low != null && high != null) label = `${fmt(low)} – ${fmt(high)}`;
  else if (low != null) label = `> ${fmt(low)}`;
  else if (high != null) label = `< ${fmt(high)}`;
  if (label && unit && (low != null || high != null)) label += ` ${unit}`;
  return { low, high, criticalLow: n(r.criticalLow), criticalHigh: n(r.criticalHigh), text: r.referenceText, label };
}

/** « 12,5 », « 12.5 », « 1 250 » -> nombre ; sinon null. */
export function parseNumber(v: string | number): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = v.replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^[-+]?\d+(\.\d+)?$/.test(s)) return null;
  return Number(s);
}

/** Alerte d'un résultat chiffré (les seuils critiques passent avant les seuils normaux). */
export function numericFlag(v: number, ref: Reference | null): string | null {
  if (!ref) return null;
  if (ref.criticalLow != null && v < ref.criticalLow) return 'critical_low';
  if (ref.criticalHigh != null && v > ref.criticalHigh) return 'critical_high';
  if (ref.low != null && v < ref.low) return 'low';
  if (ref.high != null && v > ref.high) return 'high';
  if (ref.low == null && ref.high == null) return null;
  return 'normal';
}

/** Comparaison sans accents ni majuscules (« negatif » = « Négatif »). */
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
