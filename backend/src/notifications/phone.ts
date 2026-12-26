/**
 * Numéros de téléphone mobiles malgaches.
 * « 034 12 345 67 », « 0341234567 », « 261341234567 » et « +261 34 12 345 67 »
 * deviennent tous « +261341234567 ».
 */
const OPERATORS: Record<string, string> = {
  '32': 'Orange', '37': 'Orange', '33': 'Airtel', '34': 'Yas', '38': 'Yas', '39': 'Blueline',
};

export function normalizeMgMobile(input: string | null | undefined): string | null {
  if (!input) return null;
  let d = input.replace(/[\s.\-()/]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('261')) d = d.slice(3);
  else if (d.startsWith('0')) d = d.slice(1);
  if (!/^\d{9}$/.test(d) || !OPERATORS[d.slice(0, 2)]) return null;
  return `+261${d}`;
}

/** Opérateur d'un numéro déjà normalisé (statistiques). */
export function mgOperator(e164: string): string {
  return OPERATORS[e164.slice(4, 6)] ?? 'Autre';
}

/** « +261341234567 » -> « +261 34 12 345 67 » (affichage). */
export function formatMgMobile(e164: string): string {
  const m = /^\+261(\d{2})(\d{2})(\d{3})(\d{2})$/.exec(e164);
  return m ? `+261 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : e164;
}
