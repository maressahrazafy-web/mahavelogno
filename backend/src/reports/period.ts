import { BadRequestException } from '@nestjs/common';
import { addDays, localDate, localDateTime } from '../common/time.js';

export const TZ = 'Indian/Antananarivo';
export const MAX_DAYS = 366;

export interface Period {
  from: string;        // AAAA-MM-JJ (inclus)
  to: string;          // AAAA-MM-JJ (inclus)
  days: number;
  start: Date;         // début (inclus)
  end: Date;           // fin (exclue) : lendemain de « to » à minuit
}

const diffDays = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Période demandée ; par défaut le mois en cours jusqu'à aujourd'hui. */
export function resolvePeriod(from?: string, to?: string): { cur: Period; prev: Period } {
  const today = localDate();
  const t = to ?? today;
  const f = from ?? `${t.slice(0, 7)}-01`;
  if (f > t) throw new BadRequestException('La date de début doit précéder la date de fin');
  const days = diffDays(f, t) + 1;
  if (days > MAX_DAYS) throw new BadRequestException(`Période trop longue : ${MAX_DAYS} jours au maximum`);
  const make = (a: string, b: string): Period => ({ from: a, to: b, days: diffDays(a, b) + 1, start: localDateTime(a, '00:00'), end: localDateTime(addDays(b, 1), '00:00') });
  // période précédente de même durée, juste avant
  return { cur: make(f, t), prev: make(addDays(f, -days), addDays(f, -1)) };
}

/** Indicateur avec comparaison : valeur, période précédente, évolution en %. */
export function kpi(value: number | null, previous?: number | null) {
  const v = value == null ? null : Math.round(value * 100) / 100;
  if (previous === undefined) return { value: v };
  const p = previous == null ? null : Math.round(previous * 100) / 100;
  const change = v == null || p == null || p === 0 ? null : Math.round(((v - p) / Math.abs(p)) * 1000) / 10;
  return { value: v, previous: p, changePct: change };
}

export const pct = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 10 : null);
export const round = (x: number | null | undefined, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);
