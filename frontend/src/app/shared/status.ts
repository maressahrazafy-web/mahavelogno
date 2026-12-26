/** Couleur d'étiquette PrimeNG selon le statut renvoyé par l'API. */
export type Sev = 'success' | 'info' | 'warn' | 'danger' | 'secondary' | 'contrast';
const MAP: Record<string, Sev> = {
  // rendez-vous
  requested: 'warn', scheduled: 'info', confirmed: 'info', checked_in: 'contrast', in_progress: 'warn', completed: 'success', cancelled: 'secondary', no_show: 'danger', rescheduled: 'secondary',
  // file d'attente
  waiting: 'info', called: 'warn', in_consultation: 'contrast', done: 'success', absent: 'danger', transferred: 'secondary',
  // priorités
  normal: 'secondary', priority: 'info', urgent: 'warn', emergency: 'danger',
  // consentements
  granted: 'success', refused: 'danger', revoked: 'warn', not_asked: 'secondary',
  // gravité
  // consultations, laboratoire, imagerie
  open: 'warn', closed: 'success', active: 'info', partially_dispensed: 'warn', expired: 'secondary', draft: 'secondary', sample_collected: 'info', partially_validated: 'warn', validated: 'success', received: 'info', collected: 'info',
  rejected: 'danger', entered: 'warn', corrected: 'secondary', performed: 'contrast', reported: 'success', dispensed: 'success', issued: 'info',
  routine: 'secondary', stat: 'danger', low: 'warn', high: 'warn', abnormal: 'warn', critical_low: 'danger', critical_high: 'danger',
  suspected: 'secondary', probable: 'info', ruled_out: 'secondary', blocking: 'danger', warning: 'warn', info: 'info',
  // pharmacie, caisse, hospitalisation
  prepared: 'info', awaiting_payment: 'warn', paid: 'success', partially_paid: 'warn', succeeded: 'success', refunded: 'secondary', failed: 'danger', pending: 'warn',
  sent: 'info', partially_received: 'warn', ok: 'success', sous_seuil: 'warn', rupture: 'danger', critique: 'danger', a_commander: 'warn',
  admitted: 'info', discharged: 'secondary', available: 'success', occupied: 'contrast', maintenance: 'danger', out_of_service: 'secondary', reserved: 'info', cleaning: 'warn',
  given: 'success', missed: 'danger', held: 'warn', not_available: 'warn',
  mild: 'info', moderate: 'warn', severe: 'danger', life_threatening: 'danger',
};
export const sev = (s: string | null | undefined): Sev => MAP[s ?? ''] ?? 'secondary';
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
