import { Component, HostListener, computed, effect, inject, signal } from '@angular/core';
import { SwUpdate, type VersionReadyEvent } from '@angular/service-worker';
import { filter } from 'rxjs';
import { Dialog } from 'primeng/dialog';
import { Button } from 'primeng/button';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { Popover } from 'primeng/popover';
import { Menu } from 'primeng/menu';
import { Tooltip } from 'primeng/tooltip';
import type { MenuItem } from 'primeng/api';
import { Api } from '../core/api';
import { AuthService } from '../core/auth.service';
import { I18n, TPipe } from '../core/i18n.service';
import { FORMAT_PIPES } from '../core/format';
import { NAV } from './nav';
import { CurrentPatient } from '../core/current-patient';
import { Notify } from '../core/notify.service';
import { SearchDialog } from './search-dialog';
import { OfflineOutbox } from '../core/offline.service';

interface Msg { id: string; subject: string; body: string; createdAt: string; read: boolean; isCritical: boolean }

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, Popover, Menu, Tooltip, Dialog, Button, TPipe, SearchDialog, ...FORMAT_PIPES],
  templateUrl: './shell.html',
  styleUrl: './shell.scss',
})
export class Shell {
  readonly auth = inject(AuthService);
  readonly i18n = inject(I18n);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  readonly collapsed = signal(localStorage.getItem('mhv.nav') === 'min');
  readonly mobileOpen = signal(false);
  readonly searchOpen = signal(false);
  readonly online = signal(navigator.onLine);
  readonly messages = signal<Msg[]>([]);
  readonly unread = signal(0);
  readonly current = inject(CurrentPatient);
  private readonly notify = inject(Notify);
  readonly outbox = inject(OfflineOutbox);
  readonly outboxOpen = signal(false);
  readonly updateReady = signal(false);
  private readonly sw = inject(SwUpdate, { optional: true });
  private lastActivity = Date.now();
  private warned = false;
  static readonly IDLE_MINUTES = 15;

  readonly nav = computed(() => {
    this.auth.permissions();
    return NAV.map((g) => ({ ...g, items: g.items.filter((i) => this.auth.can(...(i.perms ?? []))) })).filter((g) => g.items.length);
  });
  readonly initials = computed(() => {
    const s = this.auth.me()?.staff;
    return s ? `${s.firstName[0] ?? ''}${s.lastName[0] ?? ''}`.toUpperCase() : (this.auth.me()?.email[0] ?? '?').toUpperCase();
  });
  readonly roleLabels = computed(() => { this.i18n.lang(); return (this.auth.me()?.roles ?? []).map((r) => this.i18n.t('roles.' + r)).join(', '); });
  readonly userMenu = computed<MenuItem[]>(() => {
    this.i18n.lang();
    return [
      { label: this.i18n.t('security.title'), icon: 'pi pi-shield', command: () => this.router.navigate(['/account/security']) },
      { separator: true },
      { label: this.i18n.t('auth.logout'), icon: 'pi pi-sign-out', command: () => this.logout() },
    ];
  });

  constructor() {
    effect(() => { const id = this.auth.me()?.id; if (id) void this.outbox.setUser(id); });
    if (this.sw?.isEnabled) {
      this.sw.versionUpdates.pipe(filter((e): e is VersionReadyEvent => e.type === 'VERSION_READY')).subscribe(() => this.updateReady.set(true));
      setInterval(() => void this.sw?.checkForUpdate().catch(() => false), 30 * 60_000);
    }
    void this.loadMessages();
    setInterval(() => void this.loadMessages(), 60_000);
    addEventListener('online', () => this.online.set(true));
    addEventListener('offline', () => this.online.set(false));
    // Déconnexion automatique après 15 minutes sans activité (poste partagé, CDC § 10.2)
    for (const ev of ['mousemove', 'keydown', 'click', 'touchstart', 'scroll']) addEventListener(ev, () => { this.lastActivity = Date.now(); this.warned = false; }, { passive: true });
    setInterval(() => {
      const idle = (Date.now() - this.lastActivity) / 60_000;
      if (idle >= Shell.IDLE_MINUTES) void this.auth.logout(true, true);
      else if (idle >= Shell.IDLE_MINUTES - 1 && !this.warned) { this.warned = true; this.notify.warn(this.i18n.t('shell.idleWarning')); }
    }, 15_000);
  }

  logout() {
    if (this.outbox.items().length) this.notify.warn(this.i18n.t('offline.logoutWarn'));
    void this.auth.logout();
  }
  async syncNow() {
    const n = await this.outbox.sync();
    if (n) this.notify.ok(this.i18n.t('offline.synced', { n }));
  }
  reload() { void this.sw?.activateUpdate().finally(() => location.reload()); }
  kindLabel(k: string) {
    const map: Record<string, string> = { vitals: 'patient.vitals', observation: 'consult.observation', notes: 'hosp.notes', nursingActs: 'hosp.nursingActs' };
    return this.i18n.t(map[k] ?? k);
  }

  @HostListener('document:keydown', ['$event'])
  onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); this.searchOpen.set(true); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const go: Record<string, string> = { p: '/patients', r: '/appointments', f: '/queue', d: '/' };
      const to = go[e.key.toLowerCase()];
      if (to) { e.preventDefault(); void this.router.navigateByUrl(to); }
    }
  }

  toggleNav() {
    this.collapsed.update((c) => !c);
    localStorage.setItem('mhv.nav', this.collapsed() ? 'min' : 'full');
  }

  async loadMessages() {
    if (!this.auth.loggedIn) return;
    try {
      const r = await this.api.get<{ unread: number; data: Msg[] }>('/notifications/mine', { pageSize: 8 }, { silent: true });
      this.messages.set(r.data); this.unread.set(r.unread);
    } catch { /* silencieux */ }
  }

  async read(m: Msg) {
    if (m.read) return;
    await this.api.patch(`/notifications/${m.id}/read`, {}, { silent: true });
    await this.loadMessages();
  }
}
