import { Injectable, inject, signal } from '@angular/core';
import { Api } from '../../core/api';

export interface CashSession {
  id: string; register: string; cashier: string; status: string; openedAt: string; closedAt: string | null; openingFloat: number;
  byMethod: { method: string; label: string; amount: number; count: number }[]; payments: number; cashRefunds: number; expectedCash: number;
  declaredCash: number | null; difference: number | null;
}

/** Session de caisse ouverte par l'utilisateur connecté (nécessaire pour encaisser). */
@Injectable({ providedIn: 'root' })
export class CashSessionService {
  private readonly api = inject(Api);
  readonly current = signal<CashSession | null>(null);
  async refresh() {
    const s = await this.api.get<CashSession | null>('/billing/cash-sessions/current', undefined, { silent: true }).catch(() => null);
    this.current.set(s && (s as CashSession).id && (s as CashSession).status === 'open' ? s : null);
    return this.current();
  }
}
