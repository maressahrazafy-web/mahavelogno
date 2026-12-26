/**
 * Coût réel d'un SMS.
 *
 * Un SMS est facturé par « segment ». Avec l'alphabet GSM (lettres sans accent et
 * quelques accents : é è à ù ì ò), un SMS tient en 160 caractères (153 par segment
 * au-delà). Un seul caractère hors de cet alphabet (ê, â, ô, ç, apostrophe ’, « »…)
 * fait passer tout le message en Unicode : 70 caractères (67 par segment au-delà).
 */
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXT = '^{}\\[~]|€\f';
const BASIC = new Set(GSM_BASIC);
const EXT = new Set(GSM_EXT);

export interface SmsSize { encoding: 'GSM-7' | 'UCS-2'; characters: number; segments: number; }

export function smsSize(text: string): SmsSize {
  const chars = [...text];
  if (chars.every((c) => BASIC.has(c) || EXT.has(c))) {
    const units = chars.reduce((n, c) => n + (EXT.has(c) ? 2 : 1), 0);
    return { encoding: 'GSM-7', characters: units, segments: units <= 160 ? 1 : Math.ceil(units / 153) };
  }
  const units = text.length;   // UTF-16
  return { encoding: 'UCS-2', characters: units, segments: units <= 70 ? 1 : Math.ceil(units / 67) };
}

const REPLACE: Record<string, string> = {
  '’': "'", '‘': "'", '`': "'", '´': "'", '“': '"', '”': '"', '«': '"', '»': '"', '–': '-', '—': '-', '…': '...',
  '\u00a0': ' ', '\u202f': ' ', 'œ': 'oe', 'Œ': 'OE', '°': 'o',
};

/**
 * Remplace uniquement les caractères qui feraient passer le SMS en Unicode
 * (ê -> e, ô -> o, ç -> c, ’ -> '). Les accents gratuits (é, è, à, ù) sont gardés.
 */
export function toGsm(text: string): string {
  let out = '';
  for (const c of text) {
    if (BASIC.has(c) || EXT.has(c)) { out += c; continue; }
    if (REPLACE[c] !== undefined) { out += REPLACE[c]; continue; }
    const base = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    out += [...base].every((x) => BASIC.has(x)) ? base : '?';
  }
  return out;
}
