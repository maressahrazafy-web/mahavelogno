import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { LowerCasePipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { SelectButton } from 'primeng/selectbutton';
import { DatePicker } from 'primeng/datepicker';
import { Textarea } from 'primeng/textarea';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { Tooltip } from 'primeng/tooltip';
import { TableModule } from 'primeng/table';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { isoDay } from '../patients/models';

export interface StockRow {
  drugId: string; code: string; name: string; dci: string; form: string; unit: string; isCritical: boolean; unitPrice: number;
  onHand: number; reserved: number; available: number; reorderLevel: number; status: string; nextExpiry: string | null; expiringSoon: boolean;
  expiredQty: number; quarantinedQty: number; batches: number; stockValue: number;
}
interface StockR { summary: { drugs: number; outOfStock: number; belowReorder: number; criticalOut: string[]; stockValue: number }; data: StockRow[] }
interface Batch { id: string; batchNo: string; expiryDate: string; onHand: number; reserved: number; available: number; unitCost: number; supplier: string | null; receivedAt: string; isQuarantined: boolean; state: string; fefoOrder: number | null }
interface StockAlert { type: string; level: string; drugId: string; code: string; batchId?: string; message: string }
interface RLine { drug: StockRow | null; batchNo: string; expiryDate: Date | null; quantity: number | null; unitCost: number | null }

/** Stock de la pharmacie : niveaux, lots, quarantaine, ajustements, réception de livraison. */
@Component({
  selector: 'app-stock',
  imports: [FormsModule, LowerCasePipe, RouterLink, Button, Tag, Dialog, InputText, InputNumber, Select, SelectButton, DatePicker, Textarea, IconField, InputIcon, Tooltip, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <a routerLink="/pharmacy" class="back"><i class="pi pi-arrow-left"></i> {{ 'pharm.title' | t }}</a>
    <div class="page-head">
      <div><h1>{{ 'pharm.stock' | t }}</h1><div class="sub">{{ 'pharm.value' | t }} : <b>{{ (data()?.summary?.stockValue ?? 0) | ar }}</b></div></div>
      <div class="toolbar">
        @if (auth.can('pharmacy:order', 'procurement:approve')) { <p-button [label]="'proc.title' | t" icon="pi pi-truck" severity="secondary" [outlined]="true" routerLink="/procurement" /> }
        @if (auth.can('pharmacy:stock_manage')) { <p-button [label]="'pharm.receipt' | t" icon="pi pi-download" (onClick)="openReceipt()" /> }
      </div>
    </div>

    <div class="grid cols-4" style="margin-bottom: 16px">
      <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-box"></i></span>{{ 'pharm.drugs' | t }}</span><span class="value">{{ data()?.summary?.drugs ?? 0 }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble rose"><i class="pi pi-ban"></i></span>{{ 'pharm.outOfStock' | t }}</span><span class="value">{{ data()?.summary?.outOfStock ?? 0 }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-arrow-down"></i></span>{{ 'pharm.belowReorder' | t }}</span><span class="value">{{ data()?.summary?.belowReorder ?? 0 }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-bell"></i></span>{{ 'pharm.alerts' | t }}</span><span class="value">{{ alerts().length }}</span></div>
    </div>

    @if (alerts().length) {
      <div class="card alerts">
        @for (a of alerts().slice(0, 6); track $index) {
          <div class="al" [class.danger]="a.level === 'danger'"><i class="pi" [class.pi-exclamation-triangle]="a.level === 'danger'" [class.pi-clock]="a.level !== 'danger'"></i>{{ a.message }}</div>
        }
      </div>
    }

    <div class="filters">
      <p-iconfield class="grow"><p-inputicon styleClass="pi pi-search" /><input pInputText class="w-full" [(ngModel)]="q" (ngModelChange)="soon()" [placeholder]="'rx.drugSearch' | t" /></p-iconfield>
      <p-selectbutton [options]="filterOpts()" [(ngModel)]="filter" optionLabel="label" optionValue="value" [allowEmpty]="false" (onChange)="load()" />
    </div>

    <div class="card flush">
      <p-table [value]="data()?.data ?? []" [rowHover]="true" dataKey="drugId" [paginator]="(data()?.data?.length ?? 0) > 25" [rows]="25" [loading]="loading()">
        <ng-template #header><tr>
          <th pSortableColumn="name">{{ 'pharm.drugs' | t }} <p-sortIcon field="name" /></th><th class="num" pSortableColumn="available">{{ 'pharm.available' | t }} <p-sortIcon field="available" /></th>
          <th class="num">{{ 'pharm.reserved' | t }}</th><th class="num">{{ 'pharm.reorderLevel' | t }}</th><th pSortableColumn="nextExpiry">{{ 'pharm.nextExpiry' | t }} <p-sortIcon field="nextExpiry" /></th>
          <th class="num">{{ 'pharm.value' | t }}</th><th>{{ 'common.status' | t }}</th>
        </tr></ng-template>
        <ng-template #body let-r>
          <tr class="clickable" (click)="openBatches(r)">
            <td><b>{{ r.name }}</b> @if (r.isCritical) { <span class="pill danger" [pTooltip]="'pharm.critical' | t">{{ 'pharm.critical' | t }}</span> }
              <div class="small muted"><span class="mono">{{ r.code }}</span> · {{ r.dci }} · {{ r.batches }} {{ 'pharm.batches' | t | lowercase }}</div></td>
            <td class="num"><b>{{ r.available }}</b><span class="muted small u">{{ r.unit }}</span>
              <div class="bar"><span [style.width.%]="pct(r)" [class.low]="r.status !== 'ok'"></span></div></td>
            <td class="num">{{ r.reserved || '—' }}</td>
            <td class="num">{{ r.reorderLevel }}</td>
            <td [class.flag]="r.expiringSoon">{{ r.nextExpiry ? (r.nextExpiry | d) : '—' }}
              @if (r.quarantinedQty) { <div class="tiny muted">{{ 'pharm.quarantined' | t }} : {{ r.quarantinedQty }}</div> }</td>
            <td class="num nowrap">{{ r.stockValue | ar }}</td>
            <td><p-tag [severity]="sev(r.status)" [value]="'pharm.stockStatus.' + r.status | t" /></td>
          </tr>
        </ng-template>
        <ng-template #emptymessage><tr><td colspan="7"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
      </p-table>
    </div>
  </div>

  <!-- Lots -->
  <p-dialog [visible]="!!drug()" (visibleChange)="!$event && drug.set(null)" [modal]="true" [header]="drug()?.name ?? ''" [style]="{ width: 'min(900px, 96vw)' }">
    <div class="card flush" style="box-shadow: none">
      <p-table [value]="batches()">
        <ng-template #header><tr><th>{{ 'pharm.batch' | t }}</th><th>{{ 'pharm.expiry' | t }}</th><th class="num">{{ 'pharm.onHand' | t }}</th><th class="num">{{ 'pharm.reserved' | t }}</th>
          <th class="num">{{ 'pharm.unitCost' | t }}</th><th>{{ 'pharm.supplier' | t }}</th><th></th></tr></ng-template>
        <ng-template #body let-b>
          <tr [class.q]="b.isQuarantined">
            <td class="mono"><b>{{ b.batchNo }}</b>@if (b.fefoOrder === 1) { <span class="pill ok fefo">FEFO</span> }<div class="tiny muted">{{ b.state }}</div></td>
            <td>{{ b.expiryDate | d }}</td><td class="num">{{ b.onHand }}</td><td class="num">{{ b.reserved || '—' }}</td>
            <td class="num nowrap">{{ b.unitCost | ar }}</td><td class="small">{{ b.supplier ?? '—' }}<div class="tiny muted">{{ b.receivedAt | d }}</div></td>
            <td class="nowrap">@if (auth.can('pharmacy:stock_manage')) {
              <p-button icon="pi pi-sliders-h" size="small" [text]="true" [pTooltip]="'pharm.adjust' | t" (onClick)="openAdjust(b)" />
              <p-button [icon]="b.isQuarantined ? 'pi pi-lock-open' : 'pi pi-lock'" size="small" [text]="true" [severity]="b.isQuarantined ? 'success' : 'danger'"
                        [pTooltip]="(b.isQuarantined ? 'pharm.release' : 'pharm.quarantine') | t" (onClick)="openQuarantine(b)" /> }</td>
          </tr>
        </ng-template>
        <ng-template #emptymessage><tr><td colspan="7"><div class="empty">{{ 'common.none' | t }}</div></td></tr></ng-template>
      </p-table>
    </div>
  </p-dialog>

  <!-- Ajustement / quarantaine -->
  <p-dialog [visible]="!!adj()" (visibleChange)="!$event && adj.set(null)" [modal]="true" [header]="(adjMode === 'q' ? ((adj()?.isQuarantined ? 'pharm.release' : 'pharm.quarantine') | t) : ('pharm.adjust' | t)) + ' · ' + (adj()?.batchNo ?? '')" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="stack">
      @if (adjMode === 'a') {
        <div class="field"><label>{{ 'pharm.adjustType' | t }}</label><p-select [options]="adjustOpts()" [(ngModel)]="adjType" optionLabel="label" optionValue="value" appendTo="body" /></div>
        <div class="field"><label>{{ 'bill.qty' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="adjQty" [min]="adjType === 'inventory_adjustment' ? -99999 : 1" [max]="adj()?.onHand ?? 0" /></div>
      }
      <div class="field"><label for="f-ar">{{ 'common.reason' | t }}</label><textarea id="f-ar" pTextarea [(ngModel)]="adjReason" rows="2"></textarea></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="adj.set(null)" />
      <p-button [label]="'common.confirm' | t" [disabled]="adjReason.trim().length < 3 || (adjMode === 'a' && !adjQty)" (onClick)="doAdjust()" /></ng-template>
  </p-dialog>

  <!-- Réception -->
  <p-dialog [(visible)]="receiptOpen" [modal]="true" [focusOnShow]="false" [header]="'pharm.receipt' | t" [style]="{ width: 'min(980px, 98vw)' }">
    <div class="form-grid">
      <div class="field"><label>{{ 'pharm.supplier' | t }}</label><p-select [options]="suppliers()" [(ngModel)]="rSupplier" optionLabel="name" optionValue="id" [showClear]="true" appendTo="body" /></div>
      <div class="field"><label>{{ 'pharm.receiptRef' | t }}</label><input pInputText [(ngModel)]="rRef" /></div>
    </div>
    <table class="rl">
      <thead><tr><th>{{ 'pharm.drugs' | t }}</th><th>{{ 'pharm.batch' | t }}</th><th>{{ 'pharm.expiry' | t }}</th><th>{{ 'bill.qty' | t }}</th><th>{{ 'pharm.unitCost' | t }}</th><th></th></tr></thead>
      <tbody>
        @for (l of rLines; track $index; let i = $index) {
          <tr>
            <td><p-select [options]="data()?.data ?? []" [(ngModel)]="l.drug" optionLabel="name" [filter]="true" filterBy="name,code,dci" appendTo="body" styleClass="w-full" /></td>
            <td><input pInputText [(ngModel)]="l.batchNo" class="mono w-full" /></td>
            <td><p-datepicker [(ngModel)]="l.expiryDate" dateFormat="dd/mm/yy" [minDate]="today" appendTo="body" /></td>
            <td><p-inputnumber locale="fr-FR" [(ngModel)]="l.quantity" [min]="1" inputStyleClass="n" /></td>
            <td><p-inputnumber locale="fr-FR" [(ngModel)]="l.unitCost" [min]="0" inputStyleClass="n" /></td>
            <td><p-button icon="pi pi-times" severity="secondary" [text]="true" (onClick)="rLines.splice(i, 1)" /></td>
          </tr>
        }
      </tbody>
    </table>
    <p-button [label]="'pharm.addLine' | t" icon="pi pi-plus" [text]="true" (onClick)="addRLine()" />
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="receiptOpen.set(false)" />
      <p-button [label]="'common.save' | t" icon="pi pi-check" [disabled]="!receiptValid()" [loading]="busy()" (onClick)="saveReceipt()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    .filters .grow { min-width: 240px; }
    .alerts { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; padding: 12px 16px; }
    .al { display: flex; gap: 10px; align-items: center; font-size: 13px; color: #9a3412; }
    .al.danger { color: #991b1b; font-weight: 600; }
    .num { text-align: right; } .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; }
    .bar { height: 4px; background: var(--bg); border-radius: 4px; margin-top: 4px; overflow: hidden; width: 90px; margin-left: auto; }
    .bar span { display: block; height: 100%; background: var(--brand); border-radius: 4px; }
    .bar span.low { background: var(--warn); }
    tr.q td { background: #fef2f2; } .u { margin-left: 4px; } .fefo { margin-left: 6px; font-size: 10.5px; }
    .rl { width: 100%; border-collapse: collapse; margin: 12px 0 4px; }
    .rl th { text-align: left; font-size: 11.5px; color: var(--ink-soft); text-transform: uppercase; padding: 6px; }
    .rl td { padding: 4px 6px; vertical-align: middle; }
    :host ::ng-deep .rl .n { width: 100px; }
    :host ::ng-deep .rl .p-datepicker input { width: 120px; }
  `],
})
export class Stock implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly sev = sev;
  readonly today = new Date();

  q = '';
  filter = 'all';
  readonly data = signal<StockR | null>(null);
  readonly alerts = signal<StockAlert[]>([]);
  readonly loading = signal(false);
  readonly busy = signal(false);
  private t?: ReturnType<typeof setTimeout>;

  readonly drug = signal<StockRow | null>(null);
  readonly batches = signal<Batch[]>([]);
  readonly adj = signal<Batch | null>(null);
  adjMode: 'a' | 'q' = 'a';
  adjType = 'loss';
  adjQty: number | null = null;
  adjReason = '';

  readonly receiptOpen = signal(false);
  readonly suppliers = signal<{ id: string; name: string }[]>([]);
  rSupplier: string | null = null;
  rRef = '';
  rLines: RLine[] = [];

  readonly filterOpts = computed(() => { this.i18n.lang(); return ['all', 'alert', 'out', 'low', 'expiring'].map((v) => ({ value: v, label: this.i18n.t(`pharm.filters.${v}`) })); });
  readonly adjustOpts = computed(() => { this.i18n.lang(); return ['loss', 'expired_destruction', 'return_supplier', 'inventory_adjustment'].map((v) => ({ value: v, label: this.i18n.t(`pharm.adjustTypes.${v}`) })); });

  ngOnInit() { void this.load(); void this.api.get<StockAlert[]>('/pharmacy/stock/alerts', undefined, { silent: true }).then((a) => this.alerts.set(a)).catch(() => {}); }
  soon() { clearTimeout(this.t); this.t = setTimeout(() => void this.load(), 300); }
  pct(r: StockRow) { return Math.min(100, Math.round((r.available / Math.max(1, r.reorderLevel * 2)) * 100)); }

  async load() {
    this.loading.set(true);
    try { this.data.set(await this.api.get<StockR>('/pharmacy/stock', { q: this.q.trim() || undefined, filter: this.filter })); }
    finally { this.loading.set(false); }
  }
  async openBatches(r: StockRow) {
    this.drug.set(r);
    const b = await this.api.get<{ batches: Batch[] }>(`/pharmacy/drugs/${r.drugId}/batches`);
    this.batches.set(b.batches);
  }
  openAdjust(b: Batch) { this.adjMode = 'a'; this.adjType = 'loss'; this.adjQty = null; this.adjReason = ''; this.adj.set(b); }
  openQuarantine(b: Batch) { this.adjMode = 'q'; this.adjReason = ''; this.adj.set(b); }
  async doAdjust() {
    const b = this.adj(); if (!b) return;
    if (this.adjMode === 'q') await this.api.patch(`/pharmacy/batches/${b.id}/quarantine`, { quarantined: !b.isQuarantined, reason: this.adjReason.trim() });
    else await this.api.post(`/pharmacy/batches/${b.id}/adjust`, { type: this.adjType, quantity: this.adjQty, reason: this.adjReason.trim() });
    this.notify.ok(this.i18n.t('pharm.adjusted')); this.adj.set(null);
    const d = this.drug(); if (d) await this.openBatches(d);
    await this.load();
  }

  async openReceipt() {
    if (!this.suppliers().length) this.suppliers.set(await this.api.get<{ id: string; name: string }[]>('/pharmacy/suppliers'));
    this.rSupplier = null; this.rRef = ''; this.rLines = []; this.addRLine(); this.receiptOpen.set(true);
  }
  addRLine() { this.rLines.push({ drug: null, batchNo: '', expiryDate: null, quantity: null, unitCost: null }); }
  receiptValid() { return this.rLines.length > 0 && this.rLines.every((l) => l.drug && l.batchNo.trim() && l.expiryDate && l.quantity && l.unitCost !== null); }
  async saveReceipt() {
    this.busy.set(true);
    try {
      await this.api.post('/pharmacy/receipts', {
        supplierId: this.rSupplier ?? undefined, reference: this.rRef.trim() || undefined,
        lines: this.rLines.map((l) => ({ drugId: l.drug!.drugId, batchNo: l.batchNo.trim(), expiryDate: isoDay(l.expiryDate!), quantity: l.quantity, unitCost: l.unitCost })),
      });
      this.notify.ok(this.i18n.t('pharm.received')); this.receiptOpen.set(false); await this.load();
    } finally { this.busy.set(false); }
  }
}
