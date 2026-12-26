/**
 * Variables d'environnement, vérifiées au démarrage.
 * Une valeur manquante ou invalide arrête l'application avec un message clair.
 */
export interface Env {
  NODE_ENV: 'development' | 'production' | 'test';
  PORT: number;
  DATABASE_URL: string;
  JWT_ACCESS_SECRET: string;
  JWT_ACCESS_TTL_SECONDS: number;
  REFRESH_TOKEN_TTL_DAYS: number;
  CORS_ORIGINS: string[];
  LOGIN_MAX_ATTEMPTS: number;
  LOGIN_LOCK_MINUTES: number;
  /** Documents : « local » (dossier du serveur) ou « s3 » (S3, MinIO…). */
  STORAGE_DRIVER: 'local' | 's3';
  STORAGE_DIR: string;
  /** Clé AES-256 (32 octets en base64) : les fichiers sont chiffrés avant d'être stockés. */
  DOCUMENTS_ENCRYPTION_KEY?: string;
  DOCUMENTS_MAX_MB: number;
  S3_BUCKET?: string;
  S3_REGION?: string;
  S3_ENDPOINT?: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  /** Double authentification : clé AES-256 (32 octets en base64) qui chiffre les secrets TOTP. */
  MFA_ENCRYPTION_KEY?: string;
  /** Nom affiché dans l'application d'authentification (Google Authenticator…). */
  MFA_ISSUER: string;
  /** Envoi des messages : false pour arrêter le service d'envoi (les messages restent en attente). */
  NOTIFICATIONS_WORKER: boolean;
  /** SMS : « simulation » (rien ne part), « orange » (API Orange Madagascar) ou « http » (agrégateur). */
  SMS_DRIVER: 'simulation' | 'orange' | 'http';
  SMS_SENDER_NAME: string;
  ORANGE_CLIENT_ID?: string;
  ORANGE_CLIENT_SECRET?: string;
  /** Numéro d'expéditeur Orange, ex. tel:+261320000000 */
  ORANGE_SENDER_ADDRESS?: string;
  SMS_HTTP_URL?: string;
  SMS_HTTP_TOKEN?: string;
  /** Corps JSON envoyé à l'agrégateur, avec {{to}}, {{text}} et {{sender}}. */
  SMS_HTTP_BODY: string;
  /** Secret attendu sur la route des accusés de réception. */
  SMS_WEBHOOK_SECRET?: string;
  /** E-mail : « simulation » (fichiers .eml) ou « smtp ». */
  MAIL_DRIVER: 'simulation' | 'smtp';
  MAIL_FROM: string;
  SMTP_HOST?: string;
  SMTP_PORT: number;
  SMTP_SECURE: boolean;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
  /** Dossier où sont écrits les SMS et e-mails simulés. */
  OUTBOX_DIR: string;
}

export function validateEnv(raw: Record<string, unknown>): Env {
  const errors: string[] = [];
  const str = (k: string, def?: string) => {
    const v = (raw[k] as string | undefined) ?? def;
    if (v === undefined || v === '') errors.push(`${k} est obligatoire`);
    return v ?? '';
  };
  const int = (k: string, def: number) => {
    const v = raw[k] === undefined || raw[k] === '' ? def : Number(raw[k]);
    if (!Number.isInteger(v) || v <= 0) errors.push(`${k} doit être un entier positif`);
    return v;
  };

  const opt = (k: string) => ((raw[k] as string | undefined) || undefined)?.trim() || undefined;

  const env: Env = {
    NODE_ENV: (str('NODE_ENV', 'development') as Env['NODE_ENV']),
    PORT: int('PORT', 3000),
    DATABASE_URL: str('DATABASE_URL'),
    JWT_ACCESS_SECRET: str('JWT_ACCESS_SECRET'),
    JWT_ACCESS_TTL_SECONDS: int('JWT_ACCESS_TTL_SECONDS', 900),
    REFRESH_TOKEN_TTL_DAYS: int('REFRESH_TOKEN_TTL_DAYS', 7),
    CORS_ORIGINS: str('CORS_ORIGINS', 'http://localhost:4200').split(',').map((s) => s.trim()),
    LOGIN_MAX_ATTEMPTS: int('LOGIN_MAX_ATTEMPTS', 5),
    LOGIN_LOCK_MINUTES: int('LOGIN_LOCK_MINUTES', 15),
    STORAGE_DRIVER: (str('STORAGE_DRIVER', 'local') as Env['STORAGE_DRIVER']),
    STORAGE_DIR: str('STORAGE_DIR', './storage'),
    DOCUMENTS_ENCRYPTION_KEY: (raw.DOCUMENTS_ENCRYPTION_KEY as string | undefined) || undefined,
    DOCUMENTS_MAX_MB: int('DOCUMENTS_MAX_MB', 10),
    S3_BUCKET: (raw.S3_BUCKET as string | undefined) || undefined,
    S3_REGION: (raw.S3_REGION as string | undefined) || 'us-east-1',
    S3_ENDPOINT: (raw.S3_ENDPOINT as string | undefined) || undefined,
    S3_ACCESS_KEY_ID: (raw.S3_ACCESS_KEY_ID as string | undefined) || undefined,
    S3_SECRET_ACCESS_KEY: (raw.S3_SECRET_ACCESS_KEY as string | undefined) || undefined,
    MFA_ENCRYPTION_KEY: opt('MFA_ENCRYPTION_KEY'),
    MFA_ISSUER: opt('MFA_ISSUER') ?? 'Mahavelogno',
    NOTIFICATIONS_WORKER: opt('NOTIFICATIONS_WORKER') !== 'false',
    SMS_DRIVER: (opt('SMS_DRIVER') ?? 'simulation') as Env['SMS_DRIVER'],
    SMS_SENDER_NAME: opt('SMS_SENDER_NAME') ?? 'MAHAVELOGNO',
    ORANGE_CLIENT_ID: opt('ORANGE_CLIENT_ID'),
    ORANGE_CLIENT_SECRET: opt('ORANGE_CLIENT_SECRET'),
    ORANGE_SENDER_ADDRESS: opt('ORANGE_SENDER_ADDRESS'),
    SMS_HTTP_URL: opt('SMS_HTTP_URL'),
    SMS_HTTP_TOKEN: opt('SMS_HTTP_TOKEN'),
    SMS_HTTP_BODY: opt('SMS_HTTP_BODY') ?? '{"to":"{{to}}","message":"{{text}}","sender":"{{sender}}"}',
    SMS_WEBHOOK_SECRET: opt('SMS_WEBHOOK_SECRET'),
    MAIL_DRIVER: (opt('MAIL_DRIVER') ?? 'simulation') as Env['MAIL_DRIVER'],
    MAIL_FROM: opt('MAIL_FROM') ?? 'Centre Médical Mahavelogno <no-reply@mahavelogno.mg>',
    SMTP_HOST: opt('SMTP_HOST'),
    SMTP_PORT: int('SMTP_PORT', 587),
    SMTP_SECURE: opt('SMTP_SECURE') === 'true',
    SMTP_USER: opt('SMTP_USER'),
    SMTP_PASSWORD: opt('SMTP_PASSWORD'),
    OUTBOX_DIR: opt('OUTBOX_DIR') ?? './storage/outbox',
  };

  if (env.JWT_ACCESS_SECRET && env.JWT_ACCESS_SECRET.length < 32) {
    errors.push('JWT_ACCESS_SECRET doit faire au moins 32 caractères');
  }
  if (!['development', 'production', 'test'].includes(env.NODE_ENV)) {
    errors.push('NODE_ENV doit valoir development, production ou test');
  }
  if (!['local', 's3'].includes(env.STORAGE_DRIVER)) errors.push('STORAGE_DRIVER doit valoir local ou s3');
  if (env.DOCUMENTS_ENCRYPTION_KEY && Buffer.from(env.DOCUMENTS_ENCRYPTION_KEY, 'base64').length !== 32) {
    errors.push('DOCUMENTS_ENCRYPTION_KEY doit être une clé de 32 octets en base64 (voir .env.example)');
  }
  if (env.NODE_ENV === 'production' && !env.DOCUMENTS_ENCRYPTION_KEY) errors.push('DOCUMENTS_ENCRYPTION_KEY est obligatoire en production');
  if (env.STORAGE_DRIVER === 's3' && (!env.S3_BUCKET || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY)) {
    errors.push('Stockage S3 : S3_BUCKET, S3_ACCESS_KEY_ID et S3_SECRET_ACCESS_KEY sont obligatoires');
  }
  if (env.MFA_ENCRYPTION_KEY && Buffer.from(env.MFA_ENCRYPTION_KEY, 'base64').length !== 32) {
    errors.push('MFA_ENCRYPTION_KEY doit être une clé de 32 octets en base64 (voir .env.example)');
  }
  if (env.MFA_ENCRYPTION_KEY && env.MFA_ENCRYPTION_KEY === env.DOCUMENTS_ENCRYPTION_KEY) errors.push('MFA_ENCRYPTION_KEY doit être différente de DOCUMENTS_ENCRYPTION_KEY');
  if (env.NODE_ENV === 'production' && !env.MFA_ENCRYPTION_KEY) errors.push('MFA_ENCRYPTION_KEY est obligatoire en production');
  if (env.MFA_ISSUER.length > 40 || /:/.test(env.MFA_ISSUER)) errors.push('MFA_ISSUER : 40 caractères au plus, sans « : »');
  if (!['simulation', 'orange', 'http'].includes(env.SMS_DRIVER)) errors.push('SMS_DRIVER doit valoir simulation, orange ou http');
  if (env.SMS_DRIVER === 'orange' && (!env.ORANGE_CLIENT_ID || !env.ORANGE_CLIENT_SECRET || !env.ORANGE_SENDER_ADDRESS)) {
    errors.push('SMS Orange : ORANGE_CLIENT_ID, ORANGE_CLIENT_SECRET et ORANGE_SENDER_ADDRESS sont obligatoires');
  }
  if (env.ORANGE_SENDER_ADDRESS && !/^tel:\+261\d{9}$/.test(env.ORANGE_SENDER_ADDRESS)) errors.push('ORANGE_SENDER_ADDRESS doit avoir la forme tel:+261XXXXXXXXX');
  if (env.SMS_DRIVER === 'http') {
    if (!env.SMS_HTTP_URL || !/^https:\/\//.test(env.SMS_HTTP_URL)) errors.push('SMS http : SMS_HTTP_URL est obligatoire et doit commencer par https://');
    try { JSON.parse(env.SMS_HTTP_BODY.replace(/\{\{\w+\}\}/g, 'x')); } catch { errors.push('SMS_HTTP_BODY doit être un JSON valide'); }
  }
  if (env.SMS_SENDER_NAME.length > 11 || !/^[A-Za-z0-9 ]+$/.test(env.SMS_SENDER_NAME)) errors.push('SMS_SENDER_NAME : 11 caractères au plus, lettres et chiffres');
  if (!['simulation', 'smtp'].includes(env.MAIL_DRIVER)) errors.push('MAIL_DRIVER doit valoir simulation ou smtp');
  if (env.MAIL_DRIVER === 'smtp' && !env.SMTP_HOST) errors.push('E-mail SMTP : SMTP_HOST est obligatoire');
  if (env.NODE_ENV === 'production' && env.SMS_DRIVER !== 'simulation' && !env.SMS_WEBHOOK_SECRET) {
    errors.push('SMS_WEBHOOK_SECRET est obligatoire en production avec une vraie passerelle SMS');
  }
  if (errors.length) {
    throw new Error(`Configuration invalide (fichier .env) :\n - ${errors.join('\n - ')}`);
  }
  return env;
}
