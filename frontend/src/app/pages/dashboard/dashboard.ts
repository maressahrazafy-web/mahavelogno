import { Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { LowerCasePipe } from '@angular/common';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Skeleton } from 'primeng/skeleton';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES, todayMg } from '../../core/format';
import { sev } from '../../shared/status';

interface Appt { id: string; start: string; status: string; reason: string | null; patient: { id: string; name: string; patientNo: string }; practitioner: { name: string } }
interface QueueR { counts: { waiting: number; called: number; inConsultation: number } }
interface Stats { byDoctor: { staffId: string; doctor: string; total: number; waiting: number; done: number; absent: number; averageWaitMinutes: number | null }[] }
interface Metric { value: number | null; previous: number | null; changePct: number | null }
interface Overview { activity: Record<string, Metric>; finance?: Record<string, Metric>; hospital?: Record<string, Metric> }

@Component({
  selector: 'app-dashboard',
  imports: [RouterLink, LowerCasePipe, Button, Tag, Skeleton, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div>
        <h1>{{ greeting() }}, {{ firstName() }}</h1>
        <div class="sub">{{ 'dashboard.summary' | t }} · {{ today | d }}</div>
      </div>
      <div class="toolbar">
        @if (auth.can('patients:create')) { <p-button [label]="'dashboard.newPatient' | t" icon="pi pi-user-plus" severity="secondary" routerLink="/patients/new" /> }
        @if (auth.can('appointments:create')) { <p-button [label]="'dashboard.newAppointment' | t" icon="pi pi-calendar-plus" routerLink="/appointments" [queryParams]="{ book: 1 }" /> }
      </div>
    </div>

    <div class="grid cols-4">
      @if (auth.can('appointments:read')) {
        <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-calendar"></i></span>{{ 'dashboard.appointmentsToday' | t }}</span>
          @if (loading()) { <p-skeleton height="2rem" width="4rem" /> } @else { <span class="value">{{ appts().length }}</span> }</div>
      }
      @if (auth.can('queue:read')) {
        <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-users"></i></span>{{ 'dashboard.waitingNow' | t }}</span>
          @if (loading()) { <p-skeleton height="2rem" width="4rem" /> } @else { <span class="value">{{ queue()?.counts?.waiting ?? 0 }}</span> }</div>
        <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-heart"></i></span>{{ 'dashboard.inConsultation' | t }}</span>
          @if (loading()) { <p-skeleton height="2rem" width="4rem" /> } @else { <span class="value">{{ queue()?.counts?.inConsultation ?? 0 }}</span> }</div>
        <div class="card kpi"><span class="label"><span class="icon-bubble rose"><i class="pi pi-clock"></i></span>{{ 'dashboard.avgWait' | t }}</span>
          @if (loading()) { <p-skeleton height="2rem" width="4rem" /> } @else { <span class="value">{{ avgWait() ?? '—' }}<small class="muted" style="font-size: .9rem"> {{ avgWait() !== null ? ('common.minutes' | t) : '' }}</small></span> }</div>
      }
      @for (m of overviewCards(); track m.key) {
        <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi {{ m.icon }}"></i></span>{{ m.label }}</span>
          <span class="value">{{ m.money ? (m.metric.value | ar) : (m.metric.value ?? '—') }}</span>
          @if (m.metric.changePct !== null) { <span class="trend" [class.up]="m.metric.changePct >= 0" [class.down]="m.metric.changePct < 0">{{ m.metric.changePct >= 0 ? '▲' : '▼' }} {{ m.metric.changePct }} % <span class="muted">{{ 'dashboard.vsPrevious' | t }}</span></span> }
        </div>
      }
    </div>

    <div class="grid cols-3" style="margin-top: 18px; grid-template-columns: 2fr 1fr">
      @if (auth.can('appointments:read')) {
        <div class="card flush">
          <div class="card-title" style="padding: 18px 20px 0"><h2>{{ 'dashboard.upcoming' | t }}</h2><a routerLink="/appointments">{{ 'common.seeAll' | t }} →</a></div>
          <div class="list">
            @for (a of upcoming(); track a.id) {
              <a class="li" [routerLink]="['/patients', a.patient.id]">
                <span class="time mono">{{ a.start }}</span>
                <span class="who"><b>{{ a.patient.name }}</b><small>{{ a.practitioner.name }}{{ a.reason ? ' · ' + a.reason : '' }}</small></span>
                <p-tag [severity]="sev(a.status)" [value]="'appt.status.' + a.status | t" />
              </a>
            } @empty { <div class="empty"><i class="pi pi-calendar"></i>{{ 'dashboard.noUpcoming' | t }}</div> }
          </div>
        </div>
      }
      <div class="stack">
        <div class="card">
          <div class="card-title"><h2>{{ 'dashboard.quick' | t }}</h2></div>
          <div class="quick">
            @if (auth.can('patients:read')) { <a routerLink="/patients"><i class="pi pi-search"></i>{{ 'nav.patients' | t }}</a> }
            @if (auth.can('queue:manage')) { <a routerLink="/queue" [queryParams]="{ walkin: 1 }"><i class="pi pi-ticket"></i>{{ 'dashboard.walkIn' | t }}</a> }
            @if (auth.can('queue:read')) { <a routerLink="/queue"><i class="pi pi-list-check"></i>{{ 'dashboard.openQueue' | t }}</a> }
            <a routerLink="/display" target="_blank"><i class="pi pi-desktop"></i>{{ 'nav.display' | t }}</a>
          </div>
        </div>
        @if (stats().length) {
          <div class="card">
            <div class="card-title"><h2>{{ 'dashboard.byDoctor' | t }}</h2></div>
            @for (s of stats(); track s.staffId) {
              <div class="doc"><b>{{ s.doctor }}</b><span class="pill">{{ s.waiting }} {{ 'queue.waiting' | t | lowercase }}</span><span class="pill">{{ s.done }}/{{ s.total }}</span></div>
            }
          </div>
        }
      </div>
    </div>
  </div>`,
  styles: [`
    .list { padding: 6px 10px 12px; }
    .li { display: flex; align-items: center; gap: 14px; padding: 10px; border-radius: 10px; color: inherit; text-decoration: none !important; }
    .li:hover { background: var(--bg); }
    .li .time { font-weight: 700; color: var(--brand); width: 48px; }
    .li .who { flex: 1; display: flex; flex-direction: column; min-width: 0; }
    .li .who small { color: var(--ink-soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .quick { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .quick a { display: flex; flex-direction: column; gap: 8px; padding: 14px; border: 1px solid var(--line); border-radius: 12px; color: var(--ink); text-decoration: none; font-weight: 600; font-size: 13px; transition: .15s; }
    .quick a i { color: var(--brand); font-size: 1.1rem; }
    .quick a:hover { border-color: var(--brand); box-shadow: var(--shadow); }
    .doc { display: flex; gap: 8px; align-items: center; padding: 7px 0; border-bottom: 1px dashed var(--line); }
    .doc b { flex: 1; font-weight: 600; } .doc:last-child { border: 0; }
    @media (max-width: 1100px) { .grid.cols-3 { grid-template-columns: 1fr !important; } }
  `],
})
export class Dashboard {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  readonly sev = sev;
  readonly today = todayMg();
  readonly loading = signal(true);
  readonly appts = signal<Appt[]>([]);
  readonly queue = signal<QueueR | null>(null);
  readonly stats = signal<Stats['byDoctor']>([]);
  readonly overview = signal<Overview | null>(null);

  readonly firstName = computed(() => this.auth.me()?.staff?.firstName ?? '');
  readonly greeting = computed(() => this.i18n.t(new Date().getHours() >= 18 ? 'dashboard.goodEvening' : 'dashboard.hello'));
  readonly upcoming = computed(() => {
    const now = new Intl.DateTimeFormat('fr-FR', { timeZone: 'Indian/Antananarivo', hour: '2-digit', minute: '2-digit' }).format(new Date());
    return this.appts().filter((a) => ['scheduled', 'confirmed', 'checked_in', 'requested'].includes(a.status) && a.start >= now.slice(0, 5)).slice(0, 8);
  });
  readonly avgWait = computed(() => {
    const v = this.stats().filter((s) => s.averageWaitMinutes !== null);
    return v.length ? Math.round(v.reduce((a, s) => a + s.averageWaitMinutes!, 0) / v.length) : null;
  });
  readonly overviewCards = computed(() => {
    const o = this.overview(); if (!o) return [];
    this.i18n.lang();
    const cards: { key: string; label: string; icon: string; metric: Metric; money?: boolean }[] = [];
    if (o.activity?.['patientsSeen']) cards.push({ key: 'ps', label: this.i18n.t('dashboard.patientsToday'), icon: 'pi-users', metric: o.activity['patientsSeen'] });
    const rev = o.finance?.['revenue'] ?? o.finance?.['collected'];
    if (rev) cards.push({ key: 'rev', label: this.i18n.t('dashboard.revenueToday'), icon: 'pi-wallet', metric: rev, money: true });
    const occ = o.hospital?.['occupancyPct'] ?? o.hospital?.['occupancyRatePct'];
    if (occ) cards.push({ key: 'occ', label: this.i18n.t('dashboard.occupancy') + ' (%)', icon: 'pi-building', metric: occ });
    return cards;
  });

  constructor() { void this.load(); }

  async load() {
    const jobs: Promise<unknown>[] = [];
    if (this.auth.can('appointments:read')) jobs.push(this.api.get<Page<Appt>>('/appointments', { date: this.today, pageSize: 100 }).then((r) => this.appts.set(r.data.sort((a, b) => a.start.localeCompare(b.start)))));
    if (this.auth.can('queue:read')) {
      jobs.push(this.api.get<QueueR>('/queue').then((r) => this.queue.set(r)));
      jobs.push(this.api.get<Stats>('/queue/stats').then((r) => this.stats.set(r.byDoctor)));
    }
    if (this.auth.can('reports:clinical', 'reports:finance')) jobs.push(this.api.get<Overview>('/reports/overview', { from: this.today, to: this.today }, { silent: true }).then((r) => this.overview.set(r)).catch(() => undefined));
    await Promise.allSettled(jobs);
    this.loading.set(false);
  }
}
