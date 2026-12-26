/**
 * Heure de Madagascar (Indian/Antananarivo) : UTC+3, sans heure d'été.
 * Toutes les dates sont stockées en UTC (timestamptz) ; ces fonctions
 * convertissent vers et depuis l'heure locale de la clinique.
 */
export const TZ = 'Indian/Antananarivo';
const OFFSET = '+03:00';
const OFFSET_MS = 3 * 3_600_000;

/** « 2026-12-22 » + « 08:30 » (heure locale) -> Date UTC. */
export function localDateTime(date: string, time: string): Date {
  return new Date(`${date}T${time.length === 5 ? `${time}:00` : time}${OFFSET}`);
}

/** Date UTC -> « 2026-12-22 » (jour local). */
export function localDate(d: Date = new Date()): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}

/** Date UTC -> « 08:30 » (heure locale). */
export function localTime(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(11, 16);
}

/** Jour de la semaine ISO (1 = lundi … 7 = dimanche) d'une date locale « AAAA-MM-JJ ». */
export function isoWeekday(date: string): number {
  const d = new Date(`${date}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

/** Ajoute n jours à une date locale « AAAA-MM-JJ ». */
export function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Colonne SQL TIME (lue par Prisma comme 1970-01-01THH:MM:00Z) -> « HH:MM ». */
export const sqlTimeToHHMM = (d: Date): string => d.toISOString().slice(11, 16);

/** « HH:MM » -> valeur pour une colonne SQL TIME. */
export const hhmmToSqlTime = (t: string): Date => new Date(`1970-01-01T${t}:00Z`);

/** « HH:MM » -> minutes depuis minuit. */
export const minutesOf = (t: string): number => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Date locale « AAAA-MM-JJ » -> valeur pour une colonne SQL DATE. */
export const sqlDate = (date: string): Date => new Date(`${date}T00:00:00Z`);

export const WEEKDAYS_FR = ['', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

/** « mardi 22/12/2026 à 08:30 » */
export function formatFr(d: Date): string {
  const date = localDate(d);
  return `${WEEKDAYS_FR[isoWeekday(date)]} ${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)} à ${localTime(d)}`;
}
