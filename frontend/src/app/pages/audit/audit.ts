import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { AppChart } from '../../shared/chart';
import { isoDay } from '../patients/models';

interface Log {
  id: string; at: string; atLocal: string; user: { id: string; email: string; name: string | null } | null; action: string; actionLabel: string; entity: string; entityLabel: string;
  entityId: string | null; patient: { id: string; patientNo: string; name: string } | null; purpose: string | null; ip: string | null; requestId: string | null;
  changes: { field: string; before: unknown; after: unknown }[] | null; details: unknown; oldValues?: unknown; newValues?: unknown; userAgent?: string;
}
interface Sec { period: { from: string; to: string }; perDay: { day: string; logins: number; failures: number; denied: number }[]; loginFailures: Record<string, unknown>[]; accessDenied: Record<string, unknown>[]; exports: Record<string, unknown>[]; lockedAccounts: Record<string, unknown>[] }
interface Seals { lastSeals: { id?: string; sealedAt?: string; createdAt?: string; hash?: string; sealHash?: string; fromId?: string; toId?: string; logs?: number; count?: number; sealedBy?: string }[]; unsealedLogs: number; latestSealHash: string | null }
interface Verify { intact: boolean; sealsChecked: number; logsChecked: number; latestSealHash: string | null; message: string }

const ACTIONS = ['login', 'logout', 'login_failed', 'read', 'create', 'update', 'delete', 'export', 'print', 'permission_denied'];

/** Journal d'audit : recherche, détail des modifications, sécurité, scellement et vérification d'intégrité (CDC § 10.3). */
@Component({
  selector: 'app-audit',
  imports: [FormsModule, DecimalPipe, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, Select, DatePicker, TableModule, AppChart, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head"><div><h1>{{ 'aud.title' | t }}</h1></div></div>
    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        <p-tab value="logs"><i class="pi pi-list"></i> {{ 'aud.logs' | t }}</p-tab>
        <p-tab value="security"><i class="pi pi-shield"></i> {{ 'aud.security' | t }}</p-tab>
        <p-tab value="seals"><i class="pi pi-verified"></i> {{ 'aud.seals' | t }}</p-tab>
      </p-tablist>
      <p-tabpanels>
        <p-tabpanel value="logs">
          <div class="filters">
            <p-datepicker [(ngModel)]="range" selectionMode="range" dateFormat="dd/mm/yy" [showIcon]="true" [readonlyInput]="true" [showButtonBar]="true" (onSelect)="rangeChanged()" (onClearClick)="refresh()" [placeholder]="'common.date' | t" />
            <input pInputText [(ngModel)]="userEmail" (keyup.enter)="refresh()" [placeholder]="'aud.user' | t" />
            <p-select [options]="actionOpts()" [(ngModel)]="action" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'aud.allActions' | t" (onChange)="refresh()" />
            <input pInputText [(ngModel)]="entity" (keyup.enter)="refresh()" [placeholder]="'aud.entity' | t" class="short" />
            <p-button icon="pi pi-search" (onClick)="refresh()" />
            <span class="grow"></span>
            <p-button [label]="'aud.export' | t" icon="pi pi-download" severity="secondary" [outlined]="true" (onClick)="export()" />
          </div>
          <div class="card flush">
            <p-table [value]="logs()" [lazy]="true" (onLazyLoad)="load($event)" [paginator]="true" [rows]="25" [totalRecords]="total()" [first]="first()" [loading]="loading()" [rowHover]="true" dataKey="id" [rowsPerPageOptions]="[25, 50, 100]">
              <ng-template #header><tr><th>{{ 'common.date' | t }}</th><th>{{ 'aud.user' | t }}</th><th>{{ 'aud.action' | t }}</th><th>{{ 'aud.entity' | t }}</th><th>{{ 'aud.patient' | t }}</th><th>{{ 'aud.purpose' | t }}</th><th>{{ 'aud.ip' | t }}</th></tr></ng-template>
              <ng-template #body let-l>
                <tr class="clickable" (click)="open(l)">
                  <td class="nowrap mono small">{{ l.atLocal }}</td>
                  <td class="small">{{ l.user?.name ?? l.user?.email ?? ('aud.system' | t) }}</td>
                  <td><p-tag [severity]="actionSev(l.action)" [value]="actionLabel(l.action, l.actionLabel)" /></td>
                  <td class="small">{{ l.entityLabel }}@if (l.changes?.length) { <span class="muted"> · {{ l.changes.length }}</span> }</td>
                  <td class="small">{{ l.patient?.name ?? '' }}</td>
                  <td class="small muted">{{ l.purpose ?? '' }}</td>
                  <td class="small mono muted">{{ l.ip ?? '' }}</td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="7"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <p-tabpanel value="security">
          @if (sec(); as s) {
            <div class="card"><div class="card-title"><h3>{{ 'aud.logins' | t }} · {{ s.period.from | d }} → {{ s.period.to | d }}</h3></div>
              <app-chart type="bar" [height]="220" [labels]="secDays()" [series]="[{ label: ('aud.logins' | t), data: secCol('logins') }, { label: ('aud.failures' | t), data: secCol('failures'), color: 2 }, { label: ('aud.denied' | t), data: secCol('denied'), color: 3 }]" /></div>
            <div class="grid cols-2" style="margin-top: 16px">
              <div class="card"><div class="card-title"><h3>{{ 'aud.failures' | t }}</h3></div>@for (x of s.loginFailures.slice(0, 15); track $index) { <div class="line small">{{ show(x) }}</div> } @empty { <div class="muted">{{ 'common.none' | t }}</div> }</div>
              <div class="card"><div class="card-title"><h3>{{ 'aud.denied' | t }}</h3></div>@for (x of s.accessDenied.slice(0, 15); track $index) { <div class="line small">{{ show(x) }}</div> } @empty { <div class="muted">{{ 'common.none' | t }}</div> }</div>
              <div class="card"><div class="card-title"><h3>{{ 'aud.exports' | t }}</h3></div>@for (x of s.exports.slice(0, 15); track $index) { <div class="line small">{{ show(x) }}</div> } @empty { <div class="muted">{{ 'common.none' | t }}</div> }</div>
              <div class="card"><div class="card-title"><h3>{{ 'aud.lockedAccounts' | t }}</h3></div>@for (x of s.lockedAccounts; track $index) { <div class="line small">{{ show(x) }}</div> } @empty { <div class="muted">{{ 'common.none' | t }}</div> }</div>
            </div>
          }
        </p-tabpanel>

        <p-tabpanel value="seals">
          <div class="card">
            <div class="row wrap"><span class="icon-bubble lg"><i class="pi pi-verified"></i></span>
              <div class="grow"><div class="small muted">{{ 'aud.sealHelp' | t }}</div>
                <div style="margin-top: 6px">{{ 'aud.unsealed' | t }} : <b>{{ seals()?.unsealedLogs ?? 0 }}</b></div>
                @if (seals()?.latestSealHash) { <div class="tiny mono muted">{{ 'aud.lastSeal' | t }} : {{ seals()?.latestSealHash }}</div> }</div>
              <p-button [label]="'aud.verify' | t" icon="pi pi-check-circle" severity="secondary" [outlined]="true" [loading]="busy()" (onClick)="verify()" />
              <p-button [label]="'aud.sealNow' | t" icon="pi pi-lock" [loading]="busy()" (onClick)="seal()" />
            </div>
            @if (ver(); as v) {
              <div class="alert-strip" [class.ok]="v.intact" [class.danger]="!v.intact" style="margin-top: 14px"><i class="pi" [class.pi-check-circle]="v.intact" [class.pi-exclamation-triangle]="!v.intact"></i>
                <div><b>{{ (v.intact ? 'aud.intact' : 'aud.broken') | t }}</b><div class="small">{{ v.message }} · {{ 'aud.sealsChecked' | t }} : {{ v.sealsChecked }} · {{ 'aud.logsChecked' | t }} : {{ v.logsChecked | number: '1.0-0':'fr-MG' }}</div></div></div>
            }
          </div>
          <div class="card" style="margin-top: 14px">
            @for (s of seals()?.lastSeals ?? []; track $index) {
              <div class="line small"><i class="pi pi-lock ok-i"></i><span>{{ (s.sealedAt ?? s.createdAt) | d: true }}</span><span class="muted">{{ s.sealedBy ?? '' }}</span>
                <span>{{ s.logs ?? s.count ?? '' }}</span><span class="grow mono tiny muted hash">{{ s.hash ?? s.sealHash }}</span></div>
            } @empty { <div class="muted">{{ 'common.none' | t }}</div> }
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>

  <p-dialog [visible]="!!detail()" (visibleChange)="!$event && detail.set(null)" [modal]="true" [header]="detail() ? actionLabel(detail()!.action, detail()!.actionLabel) + ' · ' + detail()!.entityLabel : ''" [style]="{ width: 'min(760px, 96vw)' }">
    @if (detail(); as l) {
      <dl class="dl">
        <dt>{{ 'common.date' | t }}</dt><dd class="mono">{{ l.atLocal }}</dd>
        <dt>{{ 'aud.user' | t }}</dt><dd>{{ l.user?.name ?? '' }} {{ l.user?.email ?? '—' }}</dd>
        <dt>{{ 'aud.entity' | t }}</dt><dd>{{ l.entityLabel }} <span class="mono tiny muted">{{ l.entity }} · {{ l.entityId }}</span></dd>
        @if (l.patient) { <dt>{{ 'aud.patient' | t }}</dt><dd>{{ l.patient.name }} <span class="mono tiny">{{ l.patient.patientNo }}</span></dd> }
        @if (l.purpose) { <dt>{{ 'aud.purpose' | t }}</dt><dd>{{ l.purpose }}</dd> }
        <dt>{{ 'aud.ip' | t }}</dt><dd class="mono">{{ l.ip ?? '—' }}</dd>
        @if (l.userAgent) { <dt>{{ 'aud.userAgent' | t }}</dt><dd class="tiny">{{ l.userAgent }}</dd> }
        @if (l.requestId) { <dt>{{ 'aud.requestId' | t }}</dt><dd class="mono tiny">{{ l.requestId }}</dd> }
      </dl>
      @if (l.changes?.length) {
        <div class="section-label" style="margin-top: 14px">{{ 'aud.changes' | t }}</div>
        <table class="ch"><thead><tr><th>{{ 'aud.field' | t }}</th><th>{{ 'aud.before' | t }}</th><th>{{ 'aud.after' | t }}</th></tr></thead>
          <tbody>@for (c of l.changes; track c.field) { <tr><td class="mono small">{{ c.field }}</td><td class="old">{{ val(c.before) }}</td><td class="new">{{ val(c.after) }}</td></tr> }</tbody></table>
      }
      @if (l.details) { <div class="section-label" style="margin-top: 14px">Détails</div><pre class="json">{{ val(l.details) }}</pre> }
    }
  </p-dialog>`,
  styles: [`
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; } .short { width: 140px; }
    .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; } .ok-i { color: var(--brand); }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .alert-strip.ok { background: #ecf7ee; border-color: #bfe3c6; color: var(--brand-ink); }
    .hash { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ch { width: 100%; border-collapse: collapse; font-size: 13px; }
    .ch th { text-align: left; font-size: 11px; text-transform: uppercase; color: var(--ink-soft); padding: 6px 8px; border-bottom: 1px solid var(--line); }
    .ch td { padding: 6px 8px; border-bottom: 1px solid var(--line); vertical-align: top; word-break: break-word; }
    .ch .old { color: #991b1b; background: #fef2f2; } .ch .new { color: var(--brand-ink); background: #ecf7ee; }
    .json { background: var(--bg); padding: 10px; border-radius: 8px; font-size: 12px; white-space: pre-wrap; max-height: 240px; overflow: auto; }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class Audit implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  tab = 'logs';
  range: Date[] | null = null; userEmail = ''; action: string | null = null; entity = '';
  readonly logs = signal<Log[]>([]); readonly total = signal(0); readonly first = signal(0); readonly loading = signal(false);
  private last: TableLazyLoadEvent = { first: 0, rows: 25 };
  readonly detail = signal<Log | null>(null);
  readonly sec = signal<Sec | null>(null);
  readonly seals = signal<Seals | null>(null);
  readonly ver = signal<Verify | null>(null);
  readonly busy = signal(false);
  readonly actionOpts = computed(() => { this.i18n.lang(); return ACTIONS.map((v) => ({ value: v, label: this.i18n.t(`aud.actions.${v}`) })); });

  ngOnInit() {
    void this.api.get<Sec>('/audit/security', undefined, { silent: true }).then((s) => this.sec.set(s)).catch(() => {});
    void this.loadSeals();
  }
  filters() {
    const [from, to] = this.range ?? [];
    return { from: from ? isoDay(from) : undefined, to: to ? isoDay(to) : from ? isoDay(from) : undefined, userEmail: this.userEmail.trim() || undefined, action: this.action, entity: this.entity.trim() || undefined };
  }
  rangeChanged() { if (this.range?.[0] && this.range?.[1]) this.refresh(); }
  refresh() { this.first.set(0); void this.load({ ...this.last, first: 0 }); }
  async load(e: TableLazyLoadEvent) {
    this.last = e; const pageSize = e.rows ?? 25; this.loading.set(true);
    try { const p = await this.api.get<Page<Log>>('/audit/logs', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, ...this.filters() }); this.logs.set(p.data); this.total.set(p.meta.total); }
    finally { this.loading.set(false); }
  }
  async open(l: Log) { this.detail.set(await this.api.get<Log>(`/audit/logs/${l.id}`)); }
  actionLabel(a: string, fallback: string) { const k = `aud.actions.${a}`; const t = this.i18n.t(k); return t === k ? fallback : t; }
  actionSev(a: string) { return a === 'login_failed' || a === 'permission_denied' || a === 'delete' ? 'danger' : a === 'update' ? 'warn' : a === 'create' ? 'success' : a === 'export' || a === 'print' ? 'info' : 'secondary'; }
  val(v: unknown) { return v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v); }
  show(x: Record<string, unknown>) { return Object.values(x).filter((v) => v !== null && typeof v !== 'object').join(' · '); }
  secDays() { return (this.sec()?.perDay ?? []).map((d) => d.day.slice(8, 10) + '/' + d.day.slice(5, 7)); }
  secCol(k: 'logins' | 'failures' | 'denied') { return (this.sec()?.perDay ?? []).map((d) => d[k]); }
  async export() {
    const { blob, name } = await this.api.file('/audit/logs/export', { ...this.filters(), format: 'xlsx' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }
  async loadSeals() { this.seals.set(await this.api.get<Seals>('/audit/seals', undefined, { silent: true }).catch(() => null)); }
  async seal() {
    this.busy.set(true);
    try { await this.api.post('/audit/seals', {}); this.notify.ok(this.i18n.t('aud.sealed')); await this.loadSeals(); await this.verify(); }
    finally { this.busy.set(false); }
  }
  async verify() {
    this.busy.set(true);
    try { this.ver.set(await this.api.get<Verify>('/audit/verify')); } finally { this.busy.set(false); }
  }
}
