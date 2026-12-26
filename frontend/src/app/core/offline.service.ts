import { HttpClient, HttpContext, HttpErrorResponse } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { SILENT } from './api';

/**
 * Saisies autorisées hors connexion (CDC § 3.13 « saisie en mode dégradé puis synchronisation différée »).
 * Volontairement limitées aux écritures sans effet immédiat sur d'autres services : constantes, observation
 * de consultation, transmissions et actes infirmiers. Ordonnances, paiements, administrations de médicaments
 * (heure réelle indispensable) et délivrances exigent le réseau.
 */
export const OFFLINE_ROUTES: { method: string; re: RegExp; key: string }[] = [
  { method: 'POST', re: /\/api\/v1\/consultations\/[\w-]+\/vitals$/, key: 'vitals' },
  { method: 'POST', re: /\/api\/v1\/patients\/[\w-]+\/vitals$/, key: 'vitals' },
  { method: 'PATCH', re: /\/api\/v1\/consultations\/[\w-]+$/, key: 'observation' },
  { method: 'POST', re: /\/api\/v1\/hospital\/stays\/[\w-]+\/notes$/, key: 'notes' },
  { method: 'POST', re: /\/api\/v1\/hospital\/stays\/[\w-]+\/nursing-acts$/, key: 'nursingActs' },
];

/** Réseau absent, serveur éteint, ou réponse « hors ligne » du service worker (504 sans corps). */
export function isNetworkError(e: HttpErrorResponse | null | undefined) {
  if (!e) return false;
  return e.status === 0 || ((e.status === 502 || e.status === 503 || e.status === 504) && !(e.error as { message?: unknown } | null)?.message);
}

export interface OutboxItem { id: string; userId: string; method: string; url: string; body: unknown; kind: string; createdAt: string; error?: string; status?: number }

const DB = 'mahavelogno-offline';
const STORE = 'outbox';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode); const req = fn(t.objectStore(STORE));
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
    t.oncomplete = () => db.close();
  });
}

/** File d'attente locale (IndexedDB) des saisies faites sans réseau, rejouées dans l'ordre au retour de la connexion. */
@Injectable({ providedIn: 'root' })
export class OfflineOutbox {
  private readonly http = inject(HttpClient);
  readonly items = signal<OutboxItem[]>([]);
  readonly syncing = signal(false);
  /** Faux tant que le serveur ne répond pas (même si le poste a du réseau). */
  readonly reachable = signal(true);
  readonly pending = computed(() => this.items().filter((i) => !i.error).length);
  readonly failed = computed(() => this.items().filter((i) => !!i.error));
  private userId = '';

  constructor() {
    if (typeof window === 'undefined' || !('indexedDB' in window)) return;
    addEventListener('online', () => void this.sync());
    setInterval(() => { if (navigator.onLine && (this.pending() || !this.reachable())) void this.ping(); }, 30_000);
  }

  /** Appelé à la connexion : ne montre et ne rejoue que les saisies de l'utilisateur connecté. */
  async setUser(id: string) { this.userId = id; await this.refresh(); if (navigator.onLine) void this.sync(); }
  async refresh() {
    if (!this.userId) { this.items.set([]); return; }
    const all = await tx<OutboxItem[]>('readonly', (s) => s.getAll()).catch(() => []);
    this.items.set(all.filter((i) => i.userId === this.userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  }
  match(method: string, url: string) { return OFFLINE_ROUTES.find((r) => r.method === method && r.re.test(url.split('?')[0])); }

  async add(method: string, url: string, body: unknown, kind: string) {
    const item: OutboxItem = { id: crypto.randomUUID(), userId: this.userId, method, url, body, kind, createdAt: new Date().toISOString() };
    await tx('readwrite', (s) => s.put(item));
    await this.refresh();
  }
  async remove(id: string) { await tx('readwrite', (s) => s.delete(id)); await this.refresh(); }
  async clearUser() { for (const i of this.items()) await tx('readwrite', (s) => s.delete(i.id)); await this.refresh(); }

  /** Vérifie si le serveur répond de nouveau, puis envoie la file. */
  async ping() {
    try { await firstValueFrom(this.http.get('/api/v1/health', { context: new HttpContext().set(SILENT, true) })); this.reachable.set(true); if (this.pending()) await this.sync(); }
    catch { this.reachable.set(false); }
  }

  /** Rejoue les saisies une par une ; s'arrête si le réseau manque encore, garde celles refusées par le serveur. */
  async sync(): Promise<number> {
    if (this.syncing() || !this.userId) return 0;
    this.syncing.set(true);
    let sent = 0;
    try {
      for (const item of this.items().filter((i) => !i.error)) {
        try {
          await firstValueFrom(this.http.request(item.method, item.url, {
            body: item.body, context: new HttpContext().set(SILENT, true), headers: { 'X-Offline-Entry': item.createdAt },
          }));
          await tx('readwrite', (s) => s.delete(item.id)); sent++;
        } catch (e) {
          const err = e as HttpErrorResponse;
          if (isNetworkError(err)) break; // toujours hors ligne : on réessaiera
          const m = (err.error as { message?: string | string[] } | null)?.message;
          await tx('readwrite', (s) => s.put({ ...item, status: err.status, error: Array.isArray(m) ? m.join(' · ') : m ?? err.statusText }));
        }
      }
    } finally { this.syncing.set(false); await this.refresh(); }
    return sent;
  }
}
