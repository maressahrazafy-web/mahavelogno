import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { API } from './api';

export interface Tokens { accessToken: string; refreshToken: string; expiresIn: number; mustChangePassword: boolean; mfaSetupRequired: boolean; recoveryCodesRemaining?: number }
export interface MfaChallenge { mfaRequired: true; mfaToken: string; expiresIn: number }
export interface Me {
  id: string; email: string; preferredLanguage: 'fr' | 'mg'; mfaEnabled: boolean; mfaSetupRequired: boolean; mustChangePassword: boolean; lastLoginAt: string | null;
  roles: string[]; permissions: string[];
  staff: { id: string; title: string | null; lastName: string; firstName: string; staffType: string; specialty: string | null; department: string | null; facilityId: string } | null;
}

const AT = 'mhv.at';
const ME = 'mhv.me';
const RT = 'mhv.rt';

/**
 * Session : jetons gardés dans l'onglet (sessionStorage), effacés à sa fermeture
 * — adapté aux postes partagés de la clinique.
 */
@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  readonly me = signal<Me | null>(null);
  readonly permissions = computed(() => new Set(this.me()?.permissions ?? []));
  readonly displayName = computed(() => {
    const m = this.me();
    if (!m) return '';
    return m.staff ? `${m.staff.title ? m.staff.title + ' ' : ''}${m.staff.firstName} ${m.staff.lastName}` : m.email;
  });
  private refreshing: Promise<boolean> | null = null;

  get accessToken() { return sessionStorage.getItem(AT); }
  get refreshToken() { return sessionStorage.getItem(RT); }
  get loggedIn() { return !!this.accessToken; }

  can(...perms: string[]) { const p = this.permissions(); return perms.length === 0 || perms.some((x) => p.has(x)); }

  async login(email: string, password: string): Promise<Tokens | MfaChallenge> {
    const r = await firstValueFrom(this.http.post<Tokens | MfaChallenge>(`${API}/auth/login`, { email, password }));
    if (!('mfaRequired' in r)) await this.store(r);
    return r;
  }

  async verifyMfa(mfaToken: string, f: { code?: string; recoveryCode?: string }) {
    const r = await firstValueFrom(this.http.post<Tokens>(`${API}/auth/mfa/verify`, { mfaToken, ...f }));
    await this.store(r);
    return r;
  }

  async store(t: Tokens) {
    sessionStorage.setItem(AT, t.accessToken);
    sessionStorage.setItem(RT, t.refreshToken);
    await this.loadMe();
  }

  async loadMe() {
    const me = await firstValueFrom(this.http.get<Me>(`${API}/auth/me`));
    this.me.set(me);
    sessionStorage.setItem(ME, JSON.stringify(me));
    return me;
  }
  /** Serveur injoignable : reprend le profil de la session en cours (mode dégradé). */
  restoreMe() {
    const raw = sessionStorage.getItem(ME);
    if (raw) this.me.set(JSON.parse(raw) as Me);
    return this.me();
  }

  /** Un seul renouvellement à la fois, même si plusieurs requêtes échouent ensemble. */
  refresh(): Promise<boolean> {
    if (!this.refreshing) {
      const rt = this.refreshToken;
      this.refreshing = (rt
        ? firstValueFrom(this.http.post<Tokens>(`${API}/auth/refresh`, { refreshToken: rt })).then((t) => {
            sessionStorage.setItem(AT, t.accessToken); sessionStorage.setItem(RT, t.refreshToken); return true;
          }).catch(() => false)
        : Promise.resolve(false)
      ).finally(() => setTimeout(() => (this.refreshing = null), 0));
    }
    return this.refreshing;
  }

  async logout(callApi = true, expired = false) {
    if (callApi && this.accessToken) await firstValueFrom(this.http.post(`${API}/auth/logout`, {})).catch(() => undefined);
    sessionStorage.removeItem(AT);
    sessionStorage.removeItem(RT);
    sessionStorage.removeItem(ME);
    this.me.set(null);
    await this.router.navigate(['/login'], { queryParams: expired ? { expired: 1 } : {} });
  }
}
