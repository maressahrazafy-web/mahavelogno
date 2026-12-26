import { Pipe, PipeTransform, inject } from '@angular/core';
import { I18n } from './i18n.service';

const TZ = 'Indian/Antananarivo';

/** Montant en Ariary : 12 500 Ar */
export function ariary(n: number | null | undefined): string {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return '—';
  return `${Math.round(Number(n)).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' ')} Ar`;
}

/** Date seule ou date et heure, toujours à l'heure de Madagascar. */
export function fmtDate(v: string | Date | null | undefined, lang: string, withTime = false): string {
  if (!v) return '—';
  const d = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00Z`) : new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  const p = new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) }).format(d);
  return p.replace(',', lang === 'mg' ? ' amin\'ny' : ' à');
}

export function fmtTime(v: string | Date | null | undefined): string {
  if (!v) return '—';
  return new Intl.DateTimeFormat('fr-FR', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(v));
}

/** Date du jour à Madagascar (AAAA-MM-JJ). */
export function todayMg(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
}

/** Numéro malgache lisible : +261 34 12 345 01 */
export function phoneMg(v: string | null | undefined): string {
  if (!v) return '—';
  const m = /^\+261(\d{2})(\d{2})(\d{3})(\d{2})$/.exec(v.replace(/\s/g, ''));
  return m ? `+261 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : v;
}

@Pipe({ name: 'ar' })
export class ArPipe implements PipeTransform { transform(v: number | null | undefined) { return ariary(v); } }

@Pipe({ name: 'd', pure: false })
export class DatePipeMg implements PipeTransform {
  private readonly i18n = inject(I18n);
  transform(v: string | Date | null | undefined, withTime = false) { return fmtDate(v, this.i18n.lang(), withTime); }
}

@Pipe({ name: 'hm' })
export class TimePipeMg implements PipeTransform { transform(v: string | Date | null | undefined) { return fmtTime(v); } }

@Pipe({ name: 'phone' })
export class PhonePipe implements PipeTransform { transform(v: string | null | undefined) { return phoneMg(v); } }

export const FORMAT_PIPES = [ArPipe, DatePipeMg, TimePipeMg, PhonePipe] as const;
