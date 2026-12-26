import { HttpClient, HttpContext, HttpContextToken, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';

export const API = '/api/v1';
/** Erreur gérée par l'écran lui-même : pas de message automatique. */
export const SILENT = new HttpContextToken<boolean>(() => false);

export interface Page<T> { data: T[]; meta: { page: number; pageSize: number; total: number; totalPages: number } }

type Params = Record<string, string | number | boolean | null | undefined>;
function params(p?: Params): HttpParams {
  let h = new HttpParams();
  for (const [k, v] of Object.entries(p ?? {})) if (v !== null && v !== undefined && v !== '') h = h.set(k, String(v));
  return h;
}

/** Accès à l'API en promesses (plus lisible avec async/await et les signaux). */
@Injectable({ providedIn: 'root' })
export class Api {
  private readonly http = inject(HttpClient);
  private ctx(silent?: boolean) { return new HttpContext().set(SILENT, !!silent); }

  get<T>(path: string, p?: Params, o: { silent?: boolean; headers?: Record<string, string> } = {}) {
    return firstValueFrom(this.http.get<T>(API + path, { params: params(p), context: this.ctx(o.silent), headers: o.headers }));
  }
  post<T>(path: string, body: unknown = {}, o: { silent?: boolean; headers?: Record<string, string> } = {}) {
    return firstValueFrom(this.http.post<T>(API + path, body, { context: this.ctx(o.silent), headers: o.headers }));
  }
  patch<T>(path: string, body: unknown = {}, o: { silent?: boolean } = {}) {
    return firstValueFrom(this.http.patch<T>(API + path, body, { context: this.ctx(o.silent) }));
  }
  put<T>(path: string, body: unknown = {}, o: { silent?: boolean } = {}) {
    return firstValueFrom(this.http.put<T>(API + path, body, { context: this.ctx(o.silent) }));
  }
  delete<T>(path: string, body?: unknown, o: { silent?: boolean } = {}) {
    return firstValueFrom(this.http.delete<T>(API + path, { body, context: this.ctx(o.silent) }));
  }
  /** Fichier (PDF, Excel, document déchiffré) : ouvert dans un nouvel onglet ou téléchargé. */
  async file(path: string, p?: Params, headers?: Record<string, string>) {
    const res = await firstValueFrom(this.http.get(API + path, { params: params(p), responseType: 'blob', observe: 'response', headers }));
    const cd = res.headers.get('Content-Disposition') ?? '';
    const name = /filename="?([^";]+)"?/.exec(cd)?.[1] ?? 'document';
    return { blob: res.body!, name };
  }
}

/** Message d'erreur lisible depuis une réponse de l'API. */
export function apiMessage(e: unknown): string {
  const err = e as { error?: { message?: string | string[] }; message?: string; status?: number };
  const m = err?.error?.message;
  if (Array.isArray(m)) return m.join(' · ');
  return m ?? err?.message ?? 'Erreur';
}
