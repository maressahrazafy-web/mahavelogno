/**
 * Réglages modifiables depuis l'administration, avec leur contrôle.
 * Un réglage absent de cette liste ne peut pas être modifié par l'API.
 */
export interface SettingDef {
  label: string;
  module: string;
  kind: 'boolean' | 'integer' | 'number' | 'object';
  example: unknown;
  /** Renvoie un message d'erreur, ou null si la valeur est correcte. */
  check: (v: unknown) => string | null;
}

const int = (min: number, max: number) => (v: unknown) =>
  Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? null : `Nombre entier attendu, entre ${min} et ${max}`;
const bool = (v: unknown) => (typeof v === 'boolean' ? null : 'Valeur oui/non attendue (true ou false)');

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const SETTINGS: Record<string, SettingDef> = {
  'notifications.quiet_hours': {
    label: 'Messages : heures de silence, aucun SMS ni e-mail aux patients (heure de Madagascar)', module: 'Messages', kind: 'object',
    example: { enabled: true, start: '20:00', end: '07:00' },
    check: (v) => {
      const o = v as { enabled?: unknown; start?: unknown; end?: unknown } | null;
      if (!o || typeof o !== 'object' || Array.isArray(o)) return 'Objet attendu : {"enabled": true, "start": "20:00", "end": "07:00"}';
      if (typeof o.enabled !== 'boolean') return '« enabled » doit valoir true ou false';
      if (typeof o.start !== 'string' || !HHMM.test(o.start) || typeof o.end !== 'string' || !HHMM.test(o.end)) return '« start » et « end » au format HH:MM';
      if (o.start === o.end) return 'Le début et la fin ne peuvent pas être identiques';
      return null;
    },
  },
  'notifications.max_attempts': {
    label: 'Messages : nombre d\'essais avant de déclarer un message en échec', module: 'Messages', kind: 'integer', example: 5, check: int(1, 10),
  },
  'sms.strip_accents': {
    label: 'SMS : remplacer les caractères qui doublent le prix (ê, ô, ç, ’…) ; é, è, à, ù sont gardés', module: 'Messages', kind: 'boolean', example: true, check: bool,
  },
  'sms.daily_limit': {
    label: 'SMS : nombre maximal de SMS envoyés par jour (garde-fou)', module: 'Messages', kind: 'integer', example: 500, check: int(0, 100_000),
  },
  'sms.unit_cost': {
    label: 'SMS : coût estimé d\'un SMS en Ariary (statistiques)', module: 'Messages', kind: 'integer', example: 80, check: int(0, 10_000),
  },
  'security.mfa_enforced': {
    label: 'Sécurité : double authentification obligatoire pour les rôles sensibles (direction, finance, administrateur, médecins, biologistes)', module: 'Sécurité', kind: 'boolean', example: true, check: bool,
  },
  'procurement.approval_threshold': {
    label: 'Achats : montant d\'une commande (Ar) à partir duquel la validation du responsable financier est obligatoire', module: 'Approvisionnement', kind: 'integer', example: 1_000_000, check: int(0, 1_000_000_000),
  },
  'procurement.coverage_days': {
    label: 'Achats : nombre de jours de consommation à couvrir par une commande proposée', module: 'Approvisionnement', kind: 'integer', example: 60, check: int(7, 365),
  },
  'inventory.approval_threshold': {
    label: 'Inventaire : valeur des écarts (Ar) au-delà de laquelle la validation du responsable financier est obligatoire', module: 'Approvisionnement', kind: 'integer', example: 200_000, check: int(0, 1_000_000_000),
  },
  'lab.validator_must_differ': {
    label: 'Laboratoire : la validation doit être faite par une autre personne que la saisie', module: 'Laboratoire', kind: 'boolean', example: true, check: bool,
  },
  'pharmacy.payment_before_dispensing': {
    label: 'Pharmacie : le patient paie à la caisse avant de recevoir ses médicaments', module: 'Pharmacie', kind: 'boolean', example: true, check: bool,
  },
  'pharmacy.reservation_hours': {
    label: 'Pharmacie : durée de mise de côté d\'une ordonnance préparée (heures)', module: 'Pharmacie', kind: 'integer', example: 24, check: int(1, 168),
  },
  'billing.cash_difference_tolerance': {
    label: 'Caisse : écart toléré à la clôture sans explication (Ar)', module: 'Caisse', kind: 'integer', example: 1000, check: int(0, 1_000_000),
  },
  'hospital.early_administration_minutes': {
    label: 'Hospitalisation : avance maximale pour donner une prise (minutes)', module: 'Hospitalisation', kind: 'integer', example: 60, check: int(0, 240),
  },
  'hospital.administration_times': {
    label: 'Hospitalisation : heures des prises selon le nombre de prises par jour', module: 'Hospitalisation', kind: 'object',
    example: { 1: ['08:00'], 2: ['08:00', '20:00'], 3: ['08:00', '14:00', '20:00'], 4: ['06:00', '12:00', '18:00', '00:00'] },
    check: (v) => {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return 'Objet attendu, par exemple {"1": ["08:00"], "2": ["08:00", "20:00"]}';
      for (const [k, times] of Object.entries(v as Record<string, unknown>)) {
        const n = Number(k);
        if (!Number.isInteger(n) || n < 1 || n > 12) return `« ${k} » : le nombre de prises par jour doit être un entier de 1 à 12`;
        if (!Array.isArray(times) || times.length !== n) return `« ${k} » : ${n} heure(s) attendue(s)`;
        if (times.some((t) => typeof t !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return `« ${k} » : heures au format HH:MM`;
        if (new Set(times).size !== times.length) return `« ${k} » : la même heure apparaît deux fois`;
      }
      return null;
    },
  },
};
