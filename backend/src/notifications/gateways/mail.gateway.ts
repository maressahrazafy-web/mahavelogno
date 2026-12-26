import { Logger } from '@nestjs/common';
import { mkdir, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import nodemailer, { type Transporter } from 'nodemailer';
import type { Env } from '../../config/env.js';
import { localDate } from '../../common/time.js';
import { GatewayError } from './gateway-error.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
}

export interface MailGateway {
  readonly name: 'simulation' | 'smtp';
  send(m: MailMessage): Promise<{ providerRef: string }>;
}

export const MAIL_GATEWAY = Symbol('MAIL_GATEWAY');

/**
 * Simulation : l'e-mail complet (pièces jointes comprises) est écrit dans
 * storage/outbox/mail/AAAA-MM-JJ/*.eml. Double-clic : il s'ouvre dans Mail.
 * Une adresse se terminant par @echec.test simule un refus définitif.
 */
export class SimulationMailGateway implements MailGateway {
  readonly name = 'simulation' as const;
  private readonly logger = new Logger('E-mail (simulation)');
  private readonly transport: Transporter;
  constructor(private readonly env: Env) {
    this.transport = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
  }

  async send(m: MailMessage) {
    if (m.to.endsWith('@echec.test')) throw new GatewayError('Simulation : adresse inconnue (550)', true);
    const info = await this.transport.sendMail({ from: this.env.MAIL_FROM, ...m });
    const ref = `SIM-${randomBytes(6).toString('hex')}`;
    const dir = join(this.env.OUTBOX_DIR, 'mail', localDate());
    await mkdir(dir, { recursive: true });
    const safe = m.to.replace(/[^\w.@-]/g, '_');
    await writeFile(join(dir, `${new Date().toISOString().slice(11, 19).replace(/:/g, '')}-${safe}-${ref}.eml`), info.message as Buffer);
    this.logger.log(`${m.to} : ${m.subject}`);
    return { providerRef: ref };
  }
}

export class SmtpMailGateway implements MailGateway {
  readonly name = 'smtp' as const;
  private readonly transport: Transporter;
  constructor(private readonly env: Env) {
    this.transport = nodemailer.createTransport({
      host: env.SMTP_HOST, port: env.SMTP_PORT, secure: env.SMTP_SECURE,
      auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD } : undefined,
      connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    });
  }

  async send(m: MailMessage) {
    try {
      const info = await this.transport.sendMail({ from: this.env.MAIL_FROM, ...m });
      return { providerRef: String(info.messageId ?? `SMTP-${Date.now()}`).slice(0, 100) };
    } catch (e) {
      const err = e as Error & { responseCode?: number };
      throw new GatewayError(`SMTP : ${err.message}`, !!err.responseCode && err.responseCode >= 500 && err.responseCode < 600);
    }
  }
}

export function createMailGateway(env: Env): MailGateway {
  return env.MAIL_DRIVER === 'smtp' ? new SmtpMailGateway(env) : new SimulationMailGateway(env);
}
