import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Select } from 'primeng/select';
import { InputText } from 'primeng/inputtext';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { SelectButton } from 'primeng/selectbutton';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';

interface RxRow {
  id: string; prescriptionNo: string; issuedAt: string; validUntil: string | null; status: string;
  patient: { id: string; patientNo: string; name: string; age: number; sex: string }; prescriber: string; drugs: string[];
  linesToServe: number; allInStock: boolean; hasAllergies: boolean; preparedDispensation: { id: string; dispensationNo: string; status: string } | null;
}
interface DspRow {
  id: string; dispensationNo: string; status: string; preparedAt: string; dispensedAt: string | null;
  patient: { id: string; patientNo: string; name: string } | null; prescriptionNo: string | null; counterSale: boolean; pharmacist: string; drugs: string[]; total: number;
}

/** Pharmacie : ordonnances à servir et délivrances (préparées, en attente de paiement, remises). CDC § 6.1. */
@Component({
  selector: 'app-pharmacy',
  imports: [FormsModule, RouterLink, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Select, InputText, IconField, InputIcon, SelectButton, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'pharm.title' | t }}</h1><div class="sub">{{ today | d }}</div></div>
      <div class="toolbar">
        <p-button [label]="'pharm.stock' | t" icon="pi pi-box" severity="secondary" [outlined]="true" routerLink="/pharmacy/stock" />
        <p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="reload()" />
      </div>
    </div>

    <div class="grid cols-3" style="margin-bottom: 18px">
      <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-file"></i></span>{{ 'pharm.toServe' | t }}</span><span class="value">{{ rxTotal() }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-wallet"></i></span>{{ 'pharm.status.awaiting_payment' | t }}</span><span class="value">{{ awaiting() }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-shopping-bag"></i></span>{{ 'pharm.status.prepared' | t }}</span><span class="value">{{ ready() }}</span></div>
    </div>

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        <p-tab value="rx"><i class="pi pi-file"></i> {{ 'pharm.toServe' | t }}</p-tab>
        <p-tab value="dsp"><i class="pi pi-shopping-bag"></i> {{ 'pharm.dispensations' | t }}</p-tab>
      </p-tablist>
      <p-tabpanels>
        <p-tabpanel value="rx">
          <div class="filters">
            <p-iconfield class="grow"><p-inputicon styleClass="pi pi-search" /><input pInputText class="w-full" [(ngModel)]="q" (ngModelChange)="searchSoon()" [placeholder]="'pharm.searchRx' | t" /></p-iconfield>
            <p-selectbutton [options]="scopeOpts()" [(ngModel)]="scope" optionLabel="label" optionValue="value" [allowEmpty]="false" (onChange)="refreshRx()" />
          </div>
          <div class="card flush">
            <p-table [value]="rx()" [lazy]="true" (onLazyLoad)="loadRx($event)" [paginator]="true" [rows]="20" [totalRecords]="rxTotal()" [loading]="loadingRx()" [first]="rxFirst()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr>
                <th>{{ 'rx.title' | t }}</th><th>{{ 'patient.title' | t }}</th><th>{{ 'pharm.drugs' | t }}</th><th>{{ 'common.date' | t }}</th><th>{{ 'common.status' | t }}</th>
              </tr></ng-template>
              <ng-template #body let-r>
                <tr class="clickable" (click)="openRx(r)">
                  <td class="mono nowrap"><b>{{ r.prescriptionNo }}</b><div class="small muted">{{ r.prescriber }}</div></td>
                  <td><b>{{ r.patient.name }}</b><div class="small muted">{{ r.patient.patientNo }} · {{ r.patient.age }} {{ 'common.years' | t }}</div></td>
                  <td><div class="chips">@for (d of r.drugs; track d) { <span class="pill mono">{{ d }}</span> }</div>
                    <div class="small muted">{{ 'pharm.linesToServe' | t: { n: r.linesToServe } }}</div></td>
                  <td class="nowrap">{{ r.issuedAt | d }}</td>
                  <td><div class="row wrap">
                    <p-tag [severity]="sev(r.status)" [value]="'pharm.rxStatus.' + r.status | t" />
                    @if (r.preparedDispensation) { <p-tag [severity]="sev(r.preparedDispensation.status)" [value]="'pharm.status.' + r.preparedDispensation.status | t" /> }
                    @if (!r.allInStock) { <span class="pill warn"><i class="pi pi-exclamation-circle"></i>{{ 'pharm.missing' | t }}</span> }
                    @if (r.hasAllergies) { <span class="pill danger"><i class="pi pi-exclamation-triangle"></i>{{ 'pharm.hasAllergies' | t }}</span> }
                  </div></td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="5"><div class="empty"><i class="pi pi-check-circle"></i>{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <p-tabpanel value="dsp">
          <div class="filters">
            <p-select [options]="dspStatusOpts()" [(ngModel)]="dspStatus" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'common.status' | t" (onChange)="refreshDsp()" />
          </div>
          <div class="card flush">
            <p-table [value]="dsp()" [lazy]="true" (onLazyLoad)="loadDsp($event)" [paginator]="true" [rows]="20" [totalRecords]="dspTotal()" [loading]="loadingDsp()" [first]="dspFirst()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr>
                <th>N°</th><th>{{ 'patient.title' | t }}</th><th>{{ 'pharm.drugs' | t }}</th><th>{{ 'common.date' | t }}</th><th class="right">{{ 'common.total' | t }}</th><th>{{ 'common.status' | t }}</th>
              </tr></ng-template>
              <ng-template #body let-r>
                <tr class="clickable" (click)="openDsp(r)" [class.ready]="r.status === 'prepared'">
                  <td class="mono nowrap"><b>{{ r.dispensationNo }}</b><div class="small muted">{{ r.prescriptionNo ?? ('pharm.counterSale' | t) }}</div></td>
                  <td>@if (r.patient) { <b>{{ r.patient.name }}</b><div class="small muted">{{ r.patient.patientNo }}</div> } @else { — }</td>
                  <td><div class="chips">@for (d of r.drugs; track d) { <span class="pill mono">{{ d }}</span> }</div></td>
                  <td class="nowrap">{{ (r.dispensedAt ?? r.preparedAt) | d: true }}</td>
                  <td class="right nowrap"><b>{{ r.total | ar }}</b></td>
                  <td><p-tag [severity]="sev(r.status)" [value]="'pharm.status.' + r.status | t" /></td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="6"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>`,
  styles: [`
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    .filters .grow { min-width: 260px; }
    .chips { display: flex; gap: 4px; flex-wrap: wrap; }
    .nowrap { white-space: nowrap; } .right { text-align: right; }
    tr.ready td:first-child { box-shadow: inset 4px 0 0 var(--brand); }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class Pharmacy implements OnInit, OnDestroy {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  readonly sev = sev;
  readonly today = new Date();

  tab = sessionStorage.getItem('mhv.pharmTab') ?? 'rx';
  q = '';
  scope: 'to_serve' | 'all' = 'to_serve';
  dspStatus: string | null = null;
  readonly rx = signal<RxRow[]>([]);
  readonly rxTotal = signal(0);
  readonly rxFirst = signal(0);
  readonly loadingRx = signal(false);
  readonly dsp = signal<DspRow[]>([]);
  readonly dspTotal = signal(0);
  readonly dspFirst = signal(0);
  readonly loadingDsp = signal(false);
  readonly awaiting = signal(0);
  readonly ready = signal(0);
  private lastRx: TableLazyLoadEvent = { first: 0, rows: 20 };
  private lastDsp: TableLazyLoadEvent = { first: 0, rows: 20 };
  private debounce?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;

  readonly scopeOpts = computed(() => { this.i18n.lang(); return [{ value: 'to_serve', label: this.i18n.t('pharm.toServe') }, { value: 'all', label: this.i18n.t('common.all') }]; });
  readonly dspStatusOpts = computed(() => { this.i18n.lang(); return ['prepared', 'awaiting_payment', 'dispensed', 'cancelled'].map((v) => ({ value: v, label: this.i18n.t(`pharm.status.${v}`) })); });

  ngOnInit() { void this.counts(); this.timer = setInterval(() => void this.reload(true), 30_000); }
  ngOnDestroy() { clearInterval(this.timer); sessionStorage.setItem('mhv.pharmTab', this.tab); }

  async counts() {
    const [a, r] = await Promise.all([
      this.api.get<Page<DspRow>>('/pharmacy/dispensations', { status: 'awaiting_payment', pageSize: 1 }, { silent: true }).catch(() => null),
      this.api.get<Page<DspRow>>('/pharmacy/dispensations', { status: 'prepared', pageSize: 1 }, { silent: true }).catch(() => null),
    ]);
    this.awaiting.set(a?.meta.total ?? 0); this.ready.set(r?.meta.total ?? 0);
  }
  async reload(silent = false) { await Promise.all([this.counts(), this.loadRx(this.lastRx, silent), this.loadDsp(this.lastDsp, silent)]); }

  searchSoon() { clearTimeout(this.debounce); this.debounce = setTimeout(() => this.refreshRx(), 300); }
  refreshRx() { this.rxFirst.set(0); void this.loadRx({ ...this.lastRx, first: 0 }); }
  refreshDsp() { this.dspFirst.set(0); void this.loadDsp({ ...this.lastDsp, first: 0 }); }

  async loadRx(e: TableLazyLoadEvent, silent = false) {
    this.lastRx = e; const pageSize = e.rows ?? 20;
    if (!silent) this.loadingRx.set(true);
    try {
      const p = await this.api.get<Page<RxRow>>('/pharmacy/prescriptions', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, q: this.q.trim() || undefined, scope: this.scope }, { silent });
      this.rx.set(p.data); this.rxTotal.set(p.meta.total);
    } finally { this.loadingRx.set(false); }
  }
  async loadDsp(e: TableLazyLoadEvent, silent = false) {
    this.lastDsp = e; const pageSize = e.rows ?? 20;
    if (!silent) this.loadingDsp.set(true);
    try {
      const p = await this.api.get<Page<DspRow>>('/pharmacy/dispensations', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, status: this.dspStatus }, { silent });
      this.dsp.set(p.data); this.dspTotal.set(p.meta.total);
    } finally { this.loadingDsp.set(false); }
  }

  openRx(r: RxRow) {
    if (r.preparedDispensation) void this.router.navigate(['/pharmacy/dispensations', r.preparedDispensation.id]);
    else void this.router.navigate(['/pharmacy/prescriptions', r.id]);
  }
  openDsp(r: DspRow) { void this.router.navigate(['/pharmacy/dispensations', r.id]); }
}
