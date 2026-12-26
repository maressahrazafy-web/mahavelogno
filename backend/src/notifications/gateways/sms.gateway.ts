import { Logger } from '@nestjs/common';
import { appendFile, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { Env } from '../../config/env.js';
import { formatFr, localDate } from '../../common/time.js';
import { GatewayError, httpCall, isPermanentStatus } from './gateway-error.js';

export interface SmsGateway {
  readonly name: 'simulation' | 'orange' | 'http';
  /** Envoie un SMS ; renvoie la référence de l'opérateur. */
  send(to: string, text: string, notificationId: string): Promise<{ providerRef: string }>;
}

export const SMS_GATEWAY = Symbol('SMS_GATEWAY');

/**
 * Simulation : rien ne part. Le SMS est écrit dans storage/outbox/sms-AAAA-MM-JJ.log.
 * Pour tester les échecs : un numéro finissant par 99999 échoue temporairement
 * (réseau), un numéro finissant par 99998 est refusé définitivement.
 */
export class SimulationSmsGateway implements SmsGateway {
  readonly name = 'simulation' as const;
  private readonly logger = new Logger('SMS (simulation)');
  constructor(private readonly dir: string) {}

  async send(to: string, text: string) {
    if (to.endsWith('99999')) throw new GatewayError('Simulation : réseau de l\'opérateur indisponible');
    if (to.endsWith('99998')) throw new GatewayError('Simulation : numéro refusé par l\'opérateur', true);
    const ref = `SIM-${randomBytes(6).toString('hex')}`;
    await mkdir(this.dir, { recursive: true });
    await appendFile(join(this.dir, `sms-${localDate()}.log`), `${formatFr(new Date())}  ${to}  [${ref}]\n${text}\n\n`, 'utf8');
    this.logger.log(`${to} : ${text.slice(0, 60)}${text.length > 60 ? '…' : ''}`);
    return { providerRef: ref };
  }
}

/**
 * API « SMS Madagascar » d'Orange Developer (forfaits payés avec du crédit Orange).
 * Jeton OAuth gardé en mémoire jusqu'à son expiration.
 */
export class OrangeSmsGateway implements SmsGateway {
  readonly name = 'orange' as const;
  private token: { value: string; until: number } | null = null;
  constructor(private readonly env: Env, private readonly deliveryUrl?: string) {}

  private async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.until > Date.now()) return this.token.value;
    const basic = Buffer.from(`${this.env.ORANGE_CLIENT_ID}:${this.env.ORANGE_CLIENT_SECRET}`).toString('base64');
    const res = await httpCall('https://api.orange.com/oauth/v3/token', {
      method: 'POST', headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: 'grant_type=client_credentials',
    });
    if (!res.ok) throw new GatewayError(`Orange : connexion refusée (${res.status}) — vérifiez ORANGE_CLIENT_ID et ORANGE_CLIENT_SECRET`);
    const j = (await res.json()) as { access_token: string; expires_in: number };
    this.token = { value: j.access_token, until: Date.now() + (j.expires_in - 60) * 1000 };
    return j.access_token;
  }

  async send(to: string, text: string, notificationId: string) {
    const sender = this.env.ORANGE_SENDER_ADDRESS!;
    const body = {
      outboundSMSMessageRequest: {
        address: `tel:${to}`, senderAddress: sender, senderName: this.env.SMS_SENDER_NAME,
        outboundSMSTextMessage: { message: text },
        ...(this.deliveryUrl ? { receiptRequest: { notifyURL: this.deliveryUrl, callbackData: notificationId } } : {}),
      },
    };
    const url = `https://api.orange.com/smsmessaging/v1/outbound/${encodeURIComponent(sender)}/requests`;
    let res: Response | null = null;
    for (const force of [false, true]) {
      res = await httpCall(url, {
        method: 'POST', headers: { Authorization: `Bearer ${await this.accessToken(force)}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status !== 401) break;          // jeton expiré : on en redemande un, une fois
    }
    if (!res!.ok) {
      const detail = (await res!.text()).slice(0, 300);
      if (res!.status === 403) throw new GatewayError(`Orange : envoi refusé (forfait SMS épuisé ?) ${detail}`);
      throw new GatewayError(`Orange : erreur ${res!.status} ${detail}`, isPermanentStatus(res!.status));
    }
    const j = (await res!.json().catch(() => ({}))) as { outboundSMSMessageRequest?: { resourceURL?: string } };
    const ref = j.outboundSMSMessageRequest?.resourceURL?.split('/').pop() ?? `ORANGE-${Date.now()}`;
    return { providerRef: ref.slice(0, 100) };
  }
}

/**
 * Agrégateur ou opérateur joignable en HTTPS (Yas, Airtel, agrégateur local…).
 * Le corps est décrit par SMS_HTTP_BODY, avec {{to}}, {{text}} et {{sender}}.
 */
export class HttpSmsGateway implements SmsGateway {
  readonly name = 'http' as const;
  constructor(private readonly env: Env) {}

  async send(to: string, text: string) {
    const esc = (v: string) => JSON.stringify(v).slice(1, -1);
    const body = this.env.SMS_HTTP_BODY.replace(/\{\{(to|text|sender)\}\}/g, (_, k: string) =>
      esc(k === 'to' ? to : k === 'text' ? text : this.env.SMS_SENDER_NAME));
    const res = await httpCall(this.env.SMS_HTTP_URL!, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(this.env.SMS_HTTP_TOKEN ? { Authorization: `Bearer ${this.env.SMS_HTTP_TOKEN}` } : {}) },
      body,
    });
    if (!res.ok) throw new GatewayError(`Passerelle SMS : erreur ${res.status} ${(await res.text()).slice(0, 300)}`, isPermanentStatus(res.status));
    const j = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const ref = [j.id, j.messageId, j.message_id, j.ref, j.reference].find((v) => typeof v === 'string' || typeof v === 'number');
    return { providerRef: String(ref ?? `HTTP-${Date.now()}`).slice(0, 100) };
  }
}

export function createSmsGateway(env: Env): SmsGateway {
  if (env.SMS_DRIVER === 'orange') return new OrangeSmsGateway(env, process.env.SMS_DELIVERY_URL || undefined);
  if (env.SMS_DRIVER === 'http') return new HttpSmsGateway(env);
  return new SimulationSmsGateway(env.OUTBOX_DIR);
}
