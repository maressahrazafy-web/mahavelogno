import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { LowerCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { MultiSelect } from 'primeng/multiselect';
import { Checkbox } from 'primeng/checkbox';
import { DatePicker } from 'primeng/datepicker';
import { Textarea } from 'primeng/textarea';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { AutoComplete, type AutoCompleteCompleteEvent } from 'primeng/autocomplete';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { isoDay } from '../patients/models';
import { CashSessionService, type CashSession } from './session';

interface InvRow { id: string; invoiceNo: string; status: string; issuedAt: string; patient: { id: string; patientNo: string; name: string }; total: number; patientShare: number; amountPaid: number; balance: number }
interface PatientHit { id: string; patientNo: string; lastName: string; firstName: string; age: number }
interface BillItem { sourceType: string; sourceId: string; type: string; typeLabel: string; description: string; date: string; quantity: number; unitPrice: number; amount: number }
interface Billable { patient: { id: string; patientNo: string; name: string; age: number }; insurance: { insurer: string; policyNo: string; coveragePct: number } | null; items: BillItem[]; total: number; estimatedPatientShare: number }
interface Act { id: string; code: string; name: string; category: string; price: number }
interface Daily {
  date: string; collected: { total: number; refunds: number; net: number; byMethod: { method: string; label?: string; amount: number; count?: number }[] };
  invoiced: { count: number; total: number; insurerShare: number; discounts: number; byType: { type: string; label?: string; amount: number; count?: number }[] };
  outstanding: { invoices: number; amount: number }; sessions: { id: string; cashier: string; status: string; difference: number | null }[];
}
interface SessRow { id: string; register: string; cashier: string; status: string; openedAt: string; closedAt: string | null; expectedCash: number | null; declaredCash: number | null; difference: number | null }

/** Caisse : facturation des prestations, factures, journée, sessions de caisse (CDC § 7). */
@Component({
  selector: 'app-billing',
  imports: [FormsModule, LowerCasePipe, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, InputNumber, Select, MultiSelect, Checkbox, DatePicker, Textarea, IconField, InputIcon, AutoComplete, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'bill.title' | t }}</h1><div class="sub">{{ today | d }}</div></div>
      <div class="toolbar"><p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="reload()" /></div>
    </div>

    <!-- Session de caisse -->
    @if (auth.can('billing:pay')) {
      <div class="card session" [class.closed]="!cash.current()">
        @if (cash.current(); as s) {
          <span class="icon-bubble"><i class="pi pi-lock-open"></i></span>
          <div class="grow"><b>{{ 'bill.sessionOpen' | t: { t: (s.openedAt | hm) } }}</b> <span class="muted small">· {{ s.register }} · {{ s.cashier }}</span>
            <div class="methods">@for (m of s.byMethod; track m.method) { <span class="pill"><i class="pi {{ methodIcon(m.method) }}"></i>{{ 'bill.methods.' + m.method | t }} <b>{{ m.amount | ar }}</b></span> }
              <span class="pill ok">{{ 'bill.expectedCash' | t }} <b>{{ s.expectedCash | ar }}</b></span></div></div>
          @if (auth.can('billing:cash_close')) { <p-button [label]="'bill.closeSession' | t" icon="pi pi-lock" severity="secondary" [outlined]="true" (onClick)="closeOpen.set(true)" /> }
        } @else {
          <span class="icon-bubble amber"><i class="pi pi-lock"></i></span>
          <div class="grow"><b>{{ 'bill.noSession' | t }}</b><div class="small muted">{{ 'bill.needSession' | t }}</div></div>
          <p-button [label]="'bill.openSession' | t" icon="pi pi-lock-open" (onClick)="openOpen.set(true)" />
        }
      </div>
    }

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        @if (auth.can('billing:create')) { <p-tab value="new"><i class="pi pi-plus-circle"></i> {{ 'bill.toInvoice' | t }}</p-tab> }
        <p-tab value="inv"><i class="pi pi-receipt"></i> {{ 'bill.invoices' | t }}</p-tab>
        <p-tab value="day"><i class="pi pi-chart-bar"></i> {{ 'bill.day' | t }}</p-tab>
        <p-tab value="sess"><i class="pi pi-history"></i> {{ 'bill.sessions' | t }}</p-tab>
      </p-tablist>
      <p-tabpanels>
        <!-- À facturer -->
        <p-tabpanel value="new">
          <div class="card">
            <p-autocomplete [(ngModel)]="patient" [suggestions]="hits()" (completeMethod)="searchPatient($event)" (onSelect)="loadBillable()" [minLength]="2" [delay]="250"
                            [placeholder]="'bill.searchPatient' | t" class="w-full" inputStyleClass="w-full" appendTo="body" [optionLabel]="hitLabel">
              <ng-template #item let-h><b>{{ h.lastName }}</b> {{ h.firstName }} <span class="muted small mono">{{ h.patientNo }} · {{ h.age }} {{ 'common.years' | t }}</span></ng-template>
            </p-autocomplete>
          </div>
          @if (billable(); as b) {
            <div class="card">
              <div class="card-title"><h3>{{ b.patient.name }} <span class="mono small muted">{{ b.patient.patientNo }}</span></h3>
                @if (b.insurance) { <span class="pill ok"><i class="pi pi-shield"></i>{{ b.insurance.insurer }} · {{ 'bill.coverage' | t: { n: b.insurance.coveragePct } }}</span> }</div>
              <div class="section-label">{{ 'bill.billable' | t }}</div>
              @for (it of b.items; track it.sourceId) {
                <label class="item"><p-checkbox [binary]="true" [(ngModel)]="sel[it.sourceId]" />
                  <span class="grow">{{ it.description }} <span class="muted small">· {{ it.typeLabel }} · {{ it.date | d }}</span></span>
                  <span class="muted small">×{{ it.quantity }}</span><b class="amt">{{ it.amount | ar }}</b></label>
              } @empty { <div class="muted small">{{ 'bill.nothingBillable' | t }}</div> }
              <div class="section-label" style="margin-top: 14px">{{ 'bill.extraActs' | t }}</div>
              <p-multiselect [options]="acts()" [(ngModel)]="extra" optionLabel="name" optionValue="code" [filter]="true" display="chip" appendTo="body" styleClass="w-full" [placeholder]="'bill.extraActs' | t">
                <ng-template #item let-a>{{ a.name }} <span class="muted small">· {{ a.price | ar }}</span></ng-template>
              </p-multiselect>
              <div class="opts">
                @if (b.insurance) { <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="useInsurance" /> {{ 'bill.useInsurance' | t }}</label> }
                @if (auth.can('billing:discount')) {
                  <div class="field"><label>{{ 'bill.discount' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="discountPct" [min]="0" [max]="100" suffix=" %" inputStyleClass="n" /></div>
                  @if (discountPct) { <div class="field grow"><label>{{ 'bill.discountReason' | t }}</label><input pInputText [(ngModel)]="discountReason" /></div> }
                }
              </div>
              <div class="row end"><span class="muted">{{ 'bill.total' | t }} : <b class="big">{{ draftTotal() | ar }}</b></span>
                <p-button [label]="'bill.createInvoice' | t" icon="pi pi-receipt" [disabled]="!canCreate()" [loading]="busy()" (onClick)="createInvoice()" /></div>
            </div>
          }
        </p-tabpanel>

        <!-- Factures -->
        <p-tabpanel value="inv">
          <div class="filters">
            <p-iconfield class="grow"><p-inputicon styleClass="pi pi-search" /><input pInputText class="w-full" [(ngModel)]="q" (ngModelChange)="soon()" [placeholder]="'patient.search' | t" /></p-iconfield>
            <p-select [options]="statusOpts()" [(ngModel)]="status" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'common.status' | t" (onChange)="refresh()" />
            <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="unpaid" (onChange)="refresh()" /> {{ 'bill.unpaidOnly' | t }}</label>
          </div>
          <div class="card flush">
            <p-table [value]="rows()" [lazy]="true" (onLazyLoad)="load($event)" [paginator]="true" [rows]="20" [totalRecords]="total()" [first]="first()" [loading]="loading()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr><th>{{ 'bill.invoiceNo' | t }}</th><th>{{ 'patient.title' | t }}</th><th>{{ 'bill.issuedAt' | t }}</th>
                <th class="num">{{ 'bill.total' | t }}</th><th class="num">{{ 'bill.patientShare' | t }}</th><th class="num">{{ 'bill.balance' | t }}</th><th>{{ 'common.status' | t }}</th></tr></ng-template>
              <ng-template #body let-r>
                <tr class="clickable" (click)="router.navigate(['/billing/invoices', r.id])">
                  <td class="mono nowrap"><b>{{ r.invoiceNo }}</b></td>
                  <td><b>{{ r.patient.name }}</b><div class="small muted">{{ r.patient.patientNo }}</div></td>
                  <td class="nowrap">{{ r.issuedAt | d: true }}</td>
                  <td class="num nowrap">{{ r.total | ar }}</td><td class="num nowrap">{{ r.patientShare | ar }}</td>
                  <td class="num nowrap" [class.flag]="r.balance > 0"><b>{{ r.balance | ar }}</b></td>
                  <td><p-tag [severity]="sev(r.status)" [value]="'bill.status.' + r.status | t" /></td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="7"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <!-- Journée -->
        <p-tabpanel value="day">
          <div class="filters"><p-datepicker [(ngModel)]="day" dateFormat="dd/mm/yy" [showIcon]="true" [maxDate]="today" (onSelect)="loadDay()" /></div>
          @if (daily(); as d) {
            <div class="grid cols-4" style="margin-bottom: 16px">
              <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-wallet"></i></span>{{ 'bill.collected' | t }}</span><span class="value">{{ d.collected.net | ar }}</span>
                @if (d.collected.refunds) { <span class="small muted">{{ 'bill.refunds' | t }} {{ d.collected.refunds | ar }}</span> }</div>
              <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-receipt"></i></span>{{ 'bill.invoiced' | t }}</span><span class="value">{{ d.invoiced.total | ar }}</span><span class="small muted">{{ d.invoiced.count }} {{ 'bill.invoices' | t | lowercase }}</span></div>
              <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-shield"></i></span>{{ 'bill.insurerShare' | t }}</span><span class="value">{{ d.invoiced.insurerShare | ar }}</span></div>
              <div class="card kpi"><span class="label"><span class="icon-bubble rose"><i class="pi pi-clock"></i></span>{{ 'bill.outstanding' | t }}</span><span class="value">{{ d.outstanding.amount | ar }}</span><span class="small muted">{{ d.outstanding.invoices }}</span></div>
            </div>
            <div class="grid cols-2">
              <div class="card"><div class="card-title"><h3>{{ 'bill.byMethod' | t }}</h3></div>
                @for (m of d.collected.byMethod; track m.method) { <div class="mline"><i class="pi {{ methodIcon(m.method) }}"></i><span class="grow">{{ 'bill.methods.' + m.method | t }}</span>
                  <span class="muted small">{{ m.count ?? '' }}</span><b>{{ m.amount | ar }}</b><div class="mbar"><span [style.width.%]="share(m.amount, d.collected.total)"></span></div></div> }
                @empty { <div class="muted">{{ 'common.none' | t }}</div> }</div>
              <div class="card"><div class="card-title"><h3>{{ 'bill.byType' | t }}</h3></div>
                @for (m of d.invoiced.byType; track m.type) { <div class="mline"><span class="grow">{{ m.label ?? m.type }}</span><span class="muted small">{{ m.count ?? '' }}</span><b>{{ m.amount | ar }}</b>
                  <div class="mbar"><span [style.width.%]="share(m.amount, d.invoiced.total)"></span></div></div> }
                @empty { <div class="muted">{{ 'common.none' | t }}</div> }</div>
            </div>
          }
        </p-tabpanel>

        <!-- Sessions -->
        <p-tabpanel value="sess">
          <div class="card flush">
            <p-table [value]="sessions()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr><th>{{ 'bill.register' | t }}</th><th>{{ 'bill.cashier' | t }}</th><th>{{ 'common.date' | t }}</th><th class="num">{{ 'bill.expectedCash' | t }}</th>
                <th class="num">{{ 'bill.declaredCash' | t }}</th><th class="num">{{ 'bill.difference' | t }}</th><th>{{ 'common.status' | t }}</th><th></th></tr></ng-template>
              <ng-template #body let-s>
                <tr><td class="mono">{{ s.register }}</td><td>{{ s.cashier }}</td><td class="nowrap">{{ s.openedAt | d: true }}@if (s.closedAt) { → {{ s.closedAt | hm }} }</td>
                  <td class="num nowrap">{{ s.expectedCash === null ? '—' : (s.expectedCash | ar) }}</td><td class="num nowrap">{{ s.declaredCash === null ? '—' : (s.declaredCash | ar) }}</td>
                  <td class="num nowrap" [class.flag]="(s.difference ?? 0) !== 0">{{ s.difference === null ? '—' : (s.difference | ar) }}</td>
                  <td><p-tag [severity]="sev(s.status)" [value]="'bill.status.' + s.status | t" /></td>
                  <td>@if (s.status === 'closed' && auth.can('billing:cash_validate')) { <p-button size="small" [label]="'bill.validateSession' | t" icon="pi pi-verified" [text]="true" (onClick)="validateSession(s)" /> }</td></tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="8"><div class="empty">{{ 'common.none' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>

  <p-dialog [(visible)]="openOpen" [modal]="true" [header]="'bill.openSession' | t" [style]="{ width: 'min(420px, 96vw)' }">
    <div class="stack">
      <div class="field"><label>{{ 'bill.openingFloat' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="openingFloat" [min]="0" suffix=" Ar" /></div>
      <div class="field"><label>{{ 'bill.register' | t }}</label><input pInputText [(ngModel)]="register" /></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="openOpen.set(false)" /><p-button [label]="'bill.openSession' | t" icon="pi pi-lock-open" (onClick)="openSession()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="closeOpen" [modal]="true" [header]="'bill.closeSession' | t" [style]="{ width: 'min(460px, 96vw)' }">
    @if (cash.current(); as s) {
      <div class="stack">
        <div class="dl"><dt>{{ 'bill.openingFloat' | t }}</dt><dd>{{ s.openingFloat | ar }}</dd><dt>{{ 'bill.expectedCash' | t }}</dt><dd><b>{{ s.expectedCash | ar }}</b></dd></div>
        <div class="field"><label>{{ 'bill.declaredCash' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="declared" [min]="0" suffix=" Ar" /></div>
        @if (declared !== null) { <div [class.flag]="declared - s.expectedCash !== 0">{{ 'bill.difference' | t }} : <b>{{ declared - s.expectedCash | ar }}</b></div> }
        <textarea pTextarea [(ngModel)]="closeNotes" rows="2" [placeholder]="'common.notes' | t"></textarea>
      </div>
    }
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="closeOpen.set(false)" />
      <p-button [label]="'bill.closeSession' | t" icon="pi pi-lock" [disabled]="declared === null" (onClick)="closeSession()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .session { display: flex; gap: 14px; align-items: center; margin-bottom: 16px; flex-wrap: wrap; border-left: 4px solid var(--brand); }
    .session.closed { border-left-color: var(--warn); }
    .session > .grow { flex: 1 1 220px; min-width: 0; }
    .session .pill { white-space: nowrap; }
    @media (max-width: 640px) { .session { gap: 10px; } .session > p-button { flex: 1 1 100%; } .session > p-button .p-button { width: 100%; } .filters .grow { min-width: 0; flex-basis: 100%; } }
    .methods { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 6px; }
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    .filters .grow { min-width: 240px; }
    .item { display: flex; gap: 12px; align-items: center; padding: 10px 0; border-bottom: 1px dashed var(--line); cursor: pointer; }
    .amt { min-width: 90px; text-align: right; }
    .opts { display: flex; gap: 16px; align-items: flex-end; flex-wrap: wrap; margin-top: 14px; }
    .big { font-size: 1.25rem; color: var(--navy); margin-right: 12px; }
    .num { text-align: right; } .nowrap { white-space: nowrap; }
    :host ::ng-deep .n { width: 90px; }
    .mline { display: grid; grid-template-columns: 20px 1fr auto auto; gap: 4px 10px; align-items: center; padding: 8px 0; }
    .mline .pi { color: var(--brand); }
    .mbar { grid-column: 1 / -1; height: 5px; background: var(--bg); border-radius: 4px; overflow: hidden; }
    .mbar span { display: block; height: 100%; background: var(--brand); }
    .dl { grid-template-columns: 1fr auto; }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
    .card + .card { margin-top: 14px; }
  `],
})
export class Billing implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  readonly cash = inject(CashSessionService);
  readonly sev = sev;
  readonly today = new Date();
  readonly methodIcon = methodIcon;

  tab = sessionStorage.getItem('mhv.billTab') ?? (this.auth.can('billing:create') ? 'new' : 'inv');
  readonly busy = signal(false);
  // facturation
  patient: PatientHit | null = null;
  readonly hits = signal<PatientHit[]>([]);
  readonly billable = signal<Billable | null>(null);
  readonly acts = signal<Act[]>([]);
  sel: Record<string, boolean> = {};
  extra: string[] = [];
  useInsurance = true;
  discountPct: number | null = null;
  discountReason = '';
  hitLabel = (h: PatientHit) => `${h.lastName} ${h.firstName}`;
  // factures
  q = ''; status: string | null = null; unpaid = true;
  readonly rows = signal<InvRow[]>([]); readonly total = signal(0); readonly first = signal(0); readonly loading = signal(false);
  private last: TableLazyLoadEvent = { first: 0, rows: 20 };
  private t?: ReturnType<typeof setTimeout>;
  // journée
  day = new Date();
  readonly daily = signal<Daily | null>(null);
  readonly sessions = signal<SessRow[]>([]);
  // session
  readonly openOpen = signal(false); openingFloat = 50000; register = 'CAISSE-1';
  readonly closeOpen = signal(false); declared: number | null = null; closeNotes = '';

  readonly statusOpts = computed(() => { this.i18n.lang(); return ['issued', 'partially_paid', 'paid', 'cancelled'].map((v) => ({ value: v, label: this.i18n.t(`bill.status.${v}`) })); });

  ngOnInit() {
    const pid = this.route.snapshot.queryParamMap.get('patientId');
    void this.reload();
    if (pid) void this.loadBillable(pid);
  }
  async reload() {
    await Promise.all([
      this.auth.can('billing:pay') ? this.cash.refresh() : Promise.resolve(),
      this.loadDay(), this.loadSessions(),
      this.auth.can('billing:create') && !this.acts().length ? this.api.get<Act[]>('/billing/acts').then((a) => this.acts.set(a)) : Promise.resolve(),
      this.load(this.last),
    ]);
  }

  async searchPatient(e: AutoCompleteCompleteEvent) {
    const p = await this.api.get<Page<PatientHit>>('/patients', { q: e.query, pageSize: 10 }, { silent: true }).catch(() => null);
    this.hits.set(p?.data ?? []);
  }
  async loadBillable(id?: string) {
    const pid = id ?? this.patient?.id; if (!pid) return;
    const b = await this.api.get<Billable>(`/billing/patients/${pid}/billable`);
    this.billable.set(b); this.sel = Object.fromEntries(b.items.map((i) => [i.sourceId, true])); this.extra = []; this.useInsurance = !!b.insurance;
    this.discountPct = null; this.discountReason = '';
  }
  draftTotal() {
    const b = this.billable(); if (!b) return 0;
    const acts = this.acts().filter((a) => this.extra.includes(a.code)).reduce((s, a) => s + a.price, 0);
    const sum = b.items.filter((i) => this.sel[i.sourceId]).reduce((s, i) => s + i.amount, 0) + acts;
    return Math.round(sum * (1 - (this.discountPct ?? 0) / 100));
  }
  canCreate() {
    const b = this.billable(); if (!b) return false;
    const any = b.items.some((i) => this.sel[i.sourceId]) || this.extra.length > 0;
    return any && (!this.discountPct || this.discountReason.trim().length >= 3);
  }
  async createInvoice() {
    const b = this.billable(); if (!b) return;
    this.busy.set(true);
    try {
      const inv = await this.api.post<{ id: string }>('/billing/invoices', {
        patientId: b.patient.id, items: b.items.filter((i) => this.sel[i.sourceId]).map((i) => ({ sourceType: i.sourceType, sourceId: i.sourceId })),
        extraActs: this.extra.map((actCode) => ({ actCode, quantity: 1 })), useInsurance: this.useInsurance,
        discountPct: this.discountPct || undefined, discountReason: this.discountPct ? this.discountReason.trim() : undefined,
      });
      this.notify.ok(this.i18n.t('bill.created'));
      sessionStorage.setItem('mhv.billTab', this.tab);
      await this.router.navigate(['/billing/invoices', inv.id]);
    } finally { this.busy.set(false); }
  }

  soon() { clearTimeout(this.t); this.t = setTimeout(() => this.refresh(), 300); }
  refresh() { this.first.set(0); void this.load({ ...this.last, first: 0 }); }
  async load(e: TableLazyLoadEvent) {
    this.last = e; const pageSize = e.rows ?? 20; this.loading.set(true);
    try {
      const p = await this.api.get<Page<InvRow>>('/billing/invoices', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, q: this.q.trim() || undefined, status: this.status, unpaid: this.unpaid || undefined });
      this.rows.set(p.data); this.total.set(p.meta.total);
    } finally { this.loading.set(false); }
  }
  async loadDay() { this.daily.set(await this.api.get<Daily>('/billing/reports/daily', { date: isoDay(this.day) }, { silent: true }).catch(() => null)); }
  async loadSessions() { this.sessions.set((await this.api.get<Page<SessRow>>('/billing/cash-sessions', { pageSize: 30 }, { silent: true }).catch(() => ({ data: [] as SessRow[] }))).data); }
  share(a: number, t: number) { return t ? Math.round((a / t) * 100) : 0; }

  async openSession() {
    await this.api.post('/billing/cash-sessions/open', { openingFloat: this.openingFloat, registerLabel: this.register.trim() || undefined });
    this.openOpen.set(false); this.notify.ok(this.i18n.t('bill.opened')); await this.reload();
  }
  async closeSession() {
    const s = this.cash.current(); if (!s) return;
    await this.api.post(`/billing/cash-sessions/${s.id}/close`, { declaredCash: this.declared, notes: this.closeNotes.trim() || undefined });
    this.closeOpen.set(false); this.declared = null; this.closeNotes = ''; this.notify.ok(this.i18n.t('bill.closedOk')); await this.reload();
  }
  async validateSession(s: SessRow) {
    await this.api.patch(`/billing/cash-sessions/${s.id}/validate`, {});
    this.notify.ok(this.i18n.t('bill.validated')); await this.loadSessions();
  }
}

export function methodIcon(m: string) {
  return m === 'cash' ? 'pi-money-bill' : ['mvola', 'orange_money', 'airtel_money'].includes(m) ? 'pi-mobile' : m === 'card' ? 'pi-credit-card' : 'pi-building-columns';
}
export type { CashSession };
