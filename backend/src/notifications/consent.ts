/**
 * Règle unique : peut-on contacter ce patient sur ce canal ?
 * On regarde le consentement le PLUS RÉCENT du type concerné, retrait compris.
 *  - SMS : autorisé sauf refus ou retrait (rappels attendus par les patients) ;
 *  - e-mail, WhatsApp : seulement avec un accord explicite.
 */
export interface ConsentRow { consentType: string; granted: boolean; revokedAt?: Date | null; collectedAt?: Date }
export type ContactChannel = 'sms' | 'email' | 'whatsapp';

const TYPE: Record<ContactChannel, string> = { sms: 'sms_contact', email: 'email_contact', whatsapp: 'whatsapp_contact' };

export function contactAllowed(consents: ConsentRow[], channel: ContactChannel): boolean {
  const last = consents
    .filter((c) => c.consentType === TYPE[channel])
    .sort((a, b) => (b.collectedAt?.getTime() ?? 0) - (a.collectedAt?.getTime() ?? 0))[0];
  if (!last) return channel === 'sms';
  return last.granted && !last.revokedAt;
}

export function consentLabel(consents: ConsentRow[], channel: ContactChannel): string {
  const last = consents.filter((c) => c.consentType === TYPE[channel]).sort((a, b) => (b.collectedAt?.getTime() ?? 0) - (a.collectedAt?.getTime() ?? 0))[0];
  if (!last) return channel === 'sms' ? 'SMS autorisés (aucun refus)' : 'Pas d\'accord pour ce canal';
  if (last.revokedAt) return 'Consentement retiré par le patient';
  return last.granted ? 'Accord du patient' : 'Refus du patient';
}
