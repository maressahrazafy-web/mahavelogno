import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { SelectButton } from 'primeng/selectbutton';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { isoDay } from '../patients/models';
import { ConsultationOpener } from './opener';
import type { ConsultRow } from './models';

interface Ticket {
  id: string; ticketNo: string; status: string; priority: string; reason: string | null; waitingMinutes: number | null; arrivedTime: string;
  patient: { id: string; patientNo: string; name: string; age: number; sex: string }; doctor: { id: string; name: string } | null;
}

/** Poste du médecin : sa file d'attente, ses consultations en cours, l'historique. */
@Component({
  selector: 'app-workstation',
  imports: [FormsModule, RouterLink, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Select, DatePicker, SelectButton, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'consult.title' | t }}</h1><div class="sub">{{ doctorName() }}</div></div>
      <div class="toolbar">
        <p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="reload()" />
        @if (auth.can('queue:manage') && staffId()) {
          <p-button [label]="'queue.callNext' | t" icon="pi pi-megaphone" severity="secondary" (onClick)="callNext()" [disabled]="!waitingCount()" />
        }
      </div>
    </div>

    <div class="grid cols-3" style="margin-bottom: 18px">
      <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-users"></i></span>{{ 'queue.waiting' | t }}</span><span class="value">{{ waitingCount() }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-heart"></i></span>{{ 'consult.open' | t }}</span><span class="value">{{ open().length }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-check-circle"></i></span>{{ 'consult.status.closed' | t }} · {{ 'common.today' | t }}</span><span class="value">{{ closedToday() }}</span></div>
    </div>

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        <p-tab value="queue"><i class="pi pi-list-check"></i> {{ 'consult.myQueue' | t }} <span class="pill">{{ tickets().length }}</span></p-tab>
        <p-tab value="open"><i class="pi pi-heart"></i> {{ 'consult.open' | t }} <span class="pill">{{ open().length }}</span></p-tab>
        <p-tab value="history"><i class="pi pi-history"></i> {{ 'consult.history' | t }}</p-tab>
      </p-tablist>
      <p-tabpanels>
        <p-tabpanel value="queue">
          <div class="card flush">
            @for (tk of tickets(); track tk.id) {
              <div class="wl-row" [class.urgent]="tk.priority === 'urgent' || tk.priority === 'emergency'">
                <span class="no mono">{{ tk.ticketNo }}</span>
                <div class="who">
                  <a [routerLink]="['/patients', tk.patient.id]"><b>{{ tk.patient.name }}</b></a>
                  <div class="small muted">{{ tk.patient.patientNo }} · {{ tk.patient.age }} {{ 'common.years' | t }}@if (tk.reason) { · {{ tk.reason }} }</div>
                </div>
                @if (tk.priority !== 'normal') { <p-tag [severity]="sev(tk.priority)" [value]="'queue.priorities.' + tk.priority | t" /> }
                <p-tag [severity]="sev(tk.status)" [value]="'queue.status.' + tk.status | t" />
                <span class="small muted wait">@if (tk.waitingMinutes !== null) { {{ tk.waitingMinutes }} {{ 'common.minutes' | t }} }</span>
                @if (auth.can('consultations:create')) {
                  <p-button size="small" [label]="(tk.status === 'in_consultation' ? 'consult.resume' : 'consult.start') | t" icon="pi pi-play" (onClick)="start(tk)" [loading]="busy() === tk.id" />
                }
              </div>
            } @empty { <div class="empty"><i class="pi pi-inbox"></i>{{ 'consult.noQueue' | t }}</div> }
          </div>
        </p-tabpanel>

        <p-tabpanel value="open">
          <div class="card flush">
            @for (c of open(); track c.id) {
              <a class="wl-row link" [routerLink]="['/consultations', c.id]">
                <span class="avatar-initials">{{ initials(c.patient.name) }}</span>
                <div class="who"><b>{{ c.patient.name }}</b>
                  <div class="small muted">{{ c.patient.patientNo }} · {{ c.patient.age }} {{ 'common.years' | t }} · {{ 'consult.types.' + c.type | t }}</div>
                  @if (c.reason) { <div class="small">{{ c.reason }}</div> }
                </div>
                <span class="small muted">{{ 'consult.startedAt' | t }} {{ c.startedAt | hm }}</span>
                <p-button size="small" [label]="'consult.resume' | t" icon="pi pi-arrow-right" iconPos="right" [text]="true" />
              </a>
            } @empty { <div class="empty"><i class="pi pi-heart"></i>{{ 'consult.noOpen' | t }}</div> }
          </div>
        </p-tabpanel>

        <p-tabpanel value="history">
          <div class="filters">
            <p-selectbutton [options]="scopeOpts()" [(ngModel)]="scope" optionLabel="label" optionValue="value" [allowEmpty]="false" (onChange)="refreshHistory()" />
            <p-select [options]="statusOpts()" [(ngModel)]="status" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'common.status' | t" (onChange)="refreshHistory()" />
            <p-datepicker [(ngModel)]="range" selectionMode="range" [readonlyInput]="true" dateFormat="dd/mm/yy" [showIcon]="true" [showButtonBar]="true" (onSelect)="rangeChanged()" (onClearClick)="refreshHistory()" [placeholder]="'common.date' | t" />
          </div>
          <div class="card flush">
            <p-table [value]="rows()" [lazy]="true" (onLazyLoad)="loadHistory($event)" [paginator]="true" [rows]="20" [totalRecords]="total()"
                     [loading]="loading()" [first]="first()" [rowHover]="true" dataKey="id" [rowsPerPageOptions]="[20, 50]">
              <ng-template #header><tr>
                <th>{{ 'common.date' | t }}</th><th>{{ 'patient.title' | t }}</th><th>{{ 'consult.type' | t }}</th><th>{{ 'common.reason' | t }}</th>
                <th>{{ 'consult.primaryDx' | t }}</th>@if (scope !== 'mine') { <th>{{ 'consult.doctor' | t }}</th> }<th>{{ 'common.status' | t }}</th>
              </tr></ng-template>
              <ng-template #body let-c>
                <tr class="clickable" (click)="go(c)">
                  <td class="nowrap">{{ c.startedAt | d: true }}</td>
                  <td><b>{{ c.patient.name }}</b><div class="small muted mono">{{ c.patient.patientNo }}</div></td>
                  <td>{{ 'consult.types.' + c.type | t }}</td>
                  <td class="ellipsis">{{ c.reason }}</td>
                  <td>@if (c.primaryDiagnosis) { <span class="mono">{{ c.primaryDiagnosis.code }}</span> {{ c.primaryDiagnosis.label }} }</td>
                  @if (scope !== 'mine') { <td>{{ c.doctor }}</td> }
                  <td><p-tag [severity]="sev(c.status)" [value]="'consult.status.' + c.status | t" /></td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="7"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>`,
  styles: [`
    .wl-row { display: flex; align-items: center; gap: 14px; padding: 14px 18px; border-bottom: 1px solid var(--line); color: inherit; text-decoration: none; flex-wrap: wrap; }
    .wl-row:last-child { border-bottom: 0; }
    .wl-row.link:hover { background: color-mix(in srgb, var(--brand) 5%, white); }
    .wl-row.urgent { box-shadow: inset 4px 0 0 var(--alert); }
    .wl-row .no { font-size: 1.15rem; font-weight: 700; color: var(--navy); min-width: 64px; white-space: nowrap; }
    .wl-row .who { flex: 1; min-width: 200px; }
    .wl-row .wait { min-width: 56px; text-align: right; }
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    tr.clickable { cursor: pointer; }
    .ellipsis { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .nowrap { white-space: nowrap; }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class Workstation implements OnInit, OnDestroy {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly opener = inject(ConsultationOpener);
  readonly sev = sev;

  tab = 'queue';
  readonly staffId = computed(() => this.auth.me()?.staff?.id ?? null);
  readonly isDoctor = computed(() => this.auth.can('consultations:create'));
  readonly doctorName = computed(() => { const s = this.auth.me()?.staff; return s ? `${s.title ?? ''} ${s.lastName} ${s.firstName}`.trim() : ''; });
  readonly tickets = signal<Ticket[]>([]);
  readonly open = signal<ConsultRow[]>([]);
  readonly closedToday = signal(0);
  readonly busy = signal<string | null>(null);
  readonly waitingCount = computed(() => this.tickets().filter((t) => t.status === 'waiting').length);

  // historique
  scope: 'mine' | 'all' = 'mine';
  status: string | null = null;
  range: Date[] | null = null;
  readonly rows = signal<ConsultRow[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly first = signal(0);
  private last: TableLazyLoadEvent = { first: 0, rows: 20 };
  private timer?: ReturnType<typeof setInterval>;

  readonly scopeOpts = computed(() => { this.i18n.lang(); return [{ label: this.i18n.t('consult.title'), value: 'mine' }, { label: this.i18n.t('common.all'), value: 'all' }]; });
  readonly statusOpts = computed(() => { this.i18n.lang(); return ['open', 'closed', 'cancelled'].map((s) => ({ value: s, label: this.i18n.t(`consult.status.${s}`) })); });

  ngOnInit() {
    if (!this.isDoctor()) { this.scope = 'all'; this.tab = 'history'; }
    void this.reload();
    this.timer = setInterval(() => void this.reload(true), 30_000);
  }
  ngOnDestroy() { clearInterval(this.timer); }

  initials(n: string) { return n.split(/\s+/).slice(0, 2).map((w) => w[0]).join(''); }

  async reload(silent = false) {
    const today = isoDay(new Date());
    const tasks: Promise<unknown>[] = [];
    if (this.isDoctor() && this.staffId() && this.auth.can('queue:read')) {
      tasks.push(this.api.get<{ tickets: Ticket[] }>('/queue', { staffId: this.staffId() }, { silent })
        .then((q) => this.tickets.set(q.tickets.filter((t) => ['waiting', 'called', 'in_consultation'].includes(t.status)))));
    }
    if (this.isDoctor()) {
      tasks.push(this.api.get<Page<ConsultRow>>('/consultations', { mine: true, status: 'open', pageSize: 50 }, { silent }).then((p) => this.open.set(p.data)));
      tasks.push(this.api.get<Page<ConsultRow>>('/consultations', { mine: true, status: 'closed', from: today, to: today, pageSize: 1 }, { silent }).then((p) => this.closedToday.set(p.meta.total)));
    }
    await Promise.all(tasks);
  }

  async callNext() {
    const r = await this.api.post<{ ticketNo?: string; ticket?: { ticketNo: string } }>('/queue/call-next', { staffId: this.staffId() });
    this.notify.ok(this.i18n.t('queue.nextCalled', { no: r.ticket?.ticketNo ?? r.ticketNo ?? '' }));
    await this.reload();
  }

  async start(tk: Ticket) {
    this.busy.set(tk.id);
    try { await this.opener.open(tk.patient.id, tk.id, tk.priority === 'emergency' ? 'emergency' : undefined); } finally { this.busy.set(null); }
  }

  go(c: ConsultRow) { void this.router.navigate(['/consultations', c.id]); }

  rangeChanged() { if (this.range?.[0] && this.range?.[1]) this.refreshHistory(); }
  refreshHistory() { this.first.set(0); void this.loadHistory({ ...this.last, first: 0 }); }

  async loadHistory(e: TableLazyLoadEvent) {
    this.last = e;
    const pageSize = e.rows ?? 20;
    this.loading.set(true);
    try {
      const [from, to] = this.range ?? [];
      const p = await this.api.get<Page<ConsultRow>>('/consultations', {
        page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, mine: this.scope === 'mine' ? true : undefined, status: this.status,
        from: from ? isoDay(from) : undefined, to: to ? isoDay(to) : from ? isoDay(from) : undefined,
      });
      this.rows.set(p.data); this.total.set(p.meta.total);
    } finally { this.loading.set(false); }
  }
}
