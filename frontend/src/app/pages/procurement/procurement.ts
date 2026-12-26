import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { MultiSelect } from 'primeng/multiselect';
import { Checkbox } from 'primeng/checkbox';
import { Textarea } from 'primeng/textarea';
import { Tooltip } from 'primeng/tooltip';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';

interface Sugg {
  drugId: string; code: string; name: string; unit: string; isCritical: boolean; available: number; onOrder: number; inDraft: number; dailyUse: number;
  coverageDays: number | null; reorderLevel: number; reorderPoint: number; suggestedQty: number; urgency: string; urgencyLabel: string;
  supplierId: string | null; supplier: string | null; leadTimeDays: number; lastUnitCost: number | null; estimatedAmount: number;
}
interface OrderRow {
  id: string; orderNo: string; status: string; supplier: { id: string; name: string }; lines: number; totalAmount: number; receivedPct: number;
  orderedAt: string | null; expectedAt: string | null; late: boolean; needsApproval: boolean; createdBy: string; createdAt: string;
}
interface InvRow { id: string; inventoryNo?: string; status: string; startedAt?: string; createdAt?: string; validatedAt?: string | null; lines?: number; batches?: number; counted?: number; gapValue?: number; startedBy?: string }
export interface Supplier {
  id: string; code: string; name: string; contact: string | null; phone: string | null; email: string | null; address: string | null; nif: string | null; stat: string | null;
  leadTimeDays: number | null; isActive: boolean; stats?: { orders: number; openOrders: number; amountLast12Months: number; lastOrderAt: string | null; averageDeliveryDays: number | null };
}

/** Approvisionnement : propositions de commande, bons de commande, inventaires, fournisseurs (CDC § 6.2). */
@Component({
  selector: 'app-procurement',
  imports: [FormsModule, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, InputNumber, Select, MultiSelect, Checkbox, Textarea, Tooltip, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'proc.title' | t }}</h1>@if (coverage()) { <div class="sub">{{ 'proc.coverage' | t: { n: coverage() } }}</div> }</div>
      <div class="toolbar"><p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="reload()" /></div>
    </div>

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        <p-tab value="sugg"><i class="pi pi-lightbulb"></i> {{ 'proc.suggestions' | t }} <span class="pill">{{ sugg().length }}</span></p-tab>
        <p-tab value="orders"><i class="pi pi-truck"></i> {{ 'proc.orders' | t }}</p-tab>
        <p-tab value="inv"><i class="pi pi-check-square"></i> {{ 'proc.inventories' | t }}</p-tab>
        <p-tab value="sup"><i class="pi pi-building"></i> {{ 'proc.suppliers' | t }}</p-tab>
      </p-tablist>
      <p-tabpanels>
        <!-- Propositions -->
        <p-tabpanel value="sugg">
          <div class="hint row wrap"><i class="pi pi-info-circle"></i><span class="grow">{{ 'proc.selectHint' | t }}</span>
            <span class="small">{{ 'proc.estimated' | t }} : <b>{{ selectedAmount() | ar }}</b></span>
            @if (auth.can('pharmacy:order')) { <p-button [label]="'proc.createOrders' | t" icon="pi pi-plus" [disabled]="!selectedCountValue" [loading]="busy()" (onClick)="createFromSuggestions()" /> }
          </div>
          <div class="card flush">
            <p-table [value]="sugg()" dataKey="drugId" [rowHover]="true">
              <ng-template #header><tr>
                <th style="width: 40px"><p-checkbox [binary]="true" [ngModel]="allChecked()" (ngModelChange)="checkAll($event)" /></th>
                <th>{{ 'pharm.drugs' | t }}</th><th class="num">{{ 'pharm.available' | t }}</th><th class="num">{{ 'proc.dailyUse' | t }}</th><th class="num">{{ 'proc.coverageDays' | t }}</th>
                <th class="num">{{ 'proc.onOrder' | t }}</th><th>{{ 'proc.supplier' | t }}</th><th class="num">{{ 'proc.suggested' | t }}</th><th class="num">{{ 'proc.estimated' | t }}</th>
              </tr></ng-template>
              <ng-template #body let-s let-i="rowIndex">
                <tr [class.urgent]="s.urgency !== 'a_commander'">
                  <td><p-checkbox [binary]="true" [(ngModel)]="pick[s.drugId]" /></td>
                  <td><b>{{ s.name }}</b> @if (s.isCritical) { <span class="pill danger">{{ 'pharm.critical' | t }}</span> }
                    <div><p-tag [severity]="sev(s.urgency)" [value]="'proc.urgency.' + s.urgency | t" [pTooltip]="s.urgencyLabel" /></div></td>
                  <td class="num">{{ s.available }}</td><td class="num">{{ s.dailyUse }}</td>
                  <td class="num" [class.flag]="(s.coverageDays ?? 0) < s.leadTimeDays">{{ s.coverageDays ?? '—' }}</td>
                  <td class="num">{{ s.onOrder + s.inDraft || '—' }}</td>
                  <td class="small">{{ s.supplier ?? '—' }}<div class="tiny muted">{{ s.leadTimeDays }} j</div></td>
                  <td class="num"><p-inputnumber locale="fr-FR" [(ngModel)]="qty[s.drugId]" [min]="1" inputStyleClass="n" /></td>
                  <td class="num nowrap">{{ (qty[s.drugId] ?? 0) * (s.lastUnitCost ?? 0) | ar }}</td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="9"><div class="empty"><i class="pi pi-check-circle"></i>{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <!-- Commandes -->
        <p-tabpanel value="orders">
          <div class="filters">
            <p-select [options]="statusOpts()" [(ngModel)]="oStatus" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'common.status' | t" (onChange)="refreshOrders()" />
            <p-select [options]="suppliers()" [(ngModel)]="oSupplier" optionLabel="name" optionValue="id" [showClear]="true" [placeholder]="'proc.supplier' | t" (onChange)="refreshOrders()" />
            <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="oLate" (onChange)="refreshOrders()" /> {{ 'proc.late' | t }}</label>
            <span class="grow"></span>
            @if (auth.can('pharmacy:order')) { <p-button [label]="'proc.newOrder' | t" icon="pi pi-plus" (onClick)="newOpen.set(true)" /> }
          </div>
          <div class="card flush">
            <p-table [value]="orders()" [lazy]="true" (onLazyLoad)="loadOrders($event)" [paginator]="true" [rows]="20" [totalRecords]="oTotal()" [first]="oFirst()" [loading]="oLoading()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr><th>{{ 'proc.orderNo' | t }}</th><th>{{ 'proc.supplier' | t }}</th><th class="num">{{ 'proc.lines' | t }}</th><th class="num">{{ 'proc.total' | t }}</th>
                <th>{{ 'proc.receivedPct' | t }}</th><th>{{ 'proc.expectedAt' | t }}</th><th>{{ 'common.status' | t }}</th></tr></ng-template>
              <ng-template #body let-o>
                <tr class="clickable" (click)="open(o.id)">
                  <td class="mono nowrap"><b>{{ o.orderNo }}</b><div class="tiny muted">{{ o.createdAt | d }}</div></td>
                  <td>{{ o.supplier.name }}</td><td class="num">{{ o.lines }}</td><td class="num nowrap">{{ o.totalAmount | ar }}</td>
                  <td><div class="bar"><span [style.width.%]="o.receivedPct"></span></div><span class="tiny muted">{{ o.receivedPct }} %</span></td>
                  <td class="nowrap" [class.flag]="o.late">{{ o.expectedAt ? (o.expectedAt | d) : '—' }}</td>
                  <td><div class="row wrap"><p-tag [severity]="sev(o.status)" [value]="'proc.status.' + o.status | t" />
                    @if (o.needsApproval) { <span class="pill warn">{{ 'proc.needsApproval' | t }}</span> } @if (o.late) { <span class="pill danger">{{ 'proc.late' | t }}</span> }</div></td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="7"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <!-- Inventaires -->
        <p-tabpanel value="inv">
          <div class="filters"><span class="grow"></span>
            @if (auth.can('pharmacy:inventory')) { <p-button [label]="'proc.startInventory' | t" icon="pi pi-plus" (onClick)="invOpen.set(true)" /> }</div>
          <div class="card flush">
            <p-table [value]="invs()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr><th>{{ 'proc.inventoryNo' | t }}</th><th>{{ 'common.date' | t }}</th><th class="num">{{ 'pharm.batches' | t }}</th><th class="num">{{ 'proc.counted' | t }}</th><th>{{ 'common.status' | t }}</th></tr></ng-template>
              <ng-template #body let-v>
                <tr class="clickable" (click)="router.navigate(['/procurement/inventories', v.id])">
                  <td class="mono"><b>{{ v.inventoryNo ?? v.id.slice(0, 8) }}</b><div class="tiny muted">{{ v.startedBy }}</div></td>
                  <td>{{ (v.startedAt ?? v.createdAt) | d: true }}</td><td class="num">{{ v.batches ?? v.lines ?? '—' }}</td><td class="num">{{ v.counted ?? '—' }}</td>
                  <td><p-tag [severity]="sev(v.status)" [value]="'proc.status.' + v.status | t" /></td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="5"><div class="empty"><i class="pi pi-check-square"></i>{{ 'common.none' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <!-- Fournisseurs -->
        <p-tabpanel value="sup">
          <div class="filters"><span class="grow"></span>
            @if (auth.can('pharmacy:order', 'procurement:approve')) { <p-button [label]="'proc.newSupplier' | t" icon="pi pi-plus" (onClick)="editSupplier(null)" /> }</div>
          <div class="grid cols-3">
            @for (s of suppliers(); track s.id) {
              <div class="card sup" [class.off]="!s.isActive">
                <div class="row"><span class="icon-bubble teal"><i class="pi pi-building"></i></span><div class="grow"><b>{{ s.name }}</b><div class="tiny muted mono">{{ s.code }}</div></div>
                  @if (auth.can('pharmacy:order', 'procurement:approve')) { <p-button icon="pi pi-pencil" [text]="true" [rounded]="true" (onClick)="editSupplier(s)" /> }</div>
                <div class="small">@if (s.contact) { {{ s.contact }} · } {{ s.phone ?? '' }}</div>
                @if (s.email) { <div class="small muted">{{ s.email }}</div> }
                @if (s.stats) {
                  <div class="stats">
                    <div><span>{{ 'proc.openOrders' | t }}</span><b>{{ s.stats.openOrders }}</b></div>
                    <div><span>{{ 'proc.avgDelivery' | t }}</span><b>{{ s.stats.averageDeliveryDays ?? s.leadTimeDays ?? '—' }} j</b></div>
                    <div><span>{{ 'proc.amount12' | t }}</span><b>{{ s.stats.amountLast12Months | ar }}</b></div>
                  </div>
                }
              </div>
            }
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>

  <p-dialog [(visible)]="newOpen" [modal]="true" [header]="'proc.newOrder' | t" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="stack">
      <div class="field"><label>{{ 'proc.supplier' | t }}</label><p-select [options]="activeSuppliers()" [(ngModel)]="newSupplier" optionLabel="name" optionValue="id" appendTo="body" /></div>
      <div class="field"><label>{{ 'proc.addDrug' | t }}</label><p-select [options]="drugs()" [(ngModel)]="newDrug" optionLabel="name" optionValue="drugId" [filter]="true" appendTo="body" /></div>
      <div class="field"><label>{{ 'bill.qty' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="newQty" [min]="1" /></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="newOpen.set(false)" />
      <p-button [label]="'common.next' | t" icon="pi pi-arrow-right" iconPos="right" [disabled]="!newSupplier || !newDrug || !newQty" (onClick)="createEmpty()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="invOpen" [modal]="true" [header]="'proc.startInventory' | t" [style]="{ width: 'min(520px, 96vw)' }">
    <div class="stack">
      <p-multiselect [options]="drugs()" [(ngModel)]="invDrugs" optionLabel="name" optionValue="drugId" [filter]="true" display="chip" [placeholder]="'proc.allDrugs' | t" appendTo="body" styleClass="w-full" />
      <div class="small muted">{{ 'proc.chooseDrugs' | t }}</div>
      <textarea pTextarea [(ngModel)]="invNotes" rows="2" [placeholder]="'common.notes' | t"></textarea>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="invOpen.set(false)" />
      <p-button [label]="'proc.startInventory' | t" icon="pi pi-play" (onClick)="startInventory()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="supOpen" [modal]="true" [header]="(sup.id ? 'proc.editSupplier' : 'proc.newSupplier') | t" [style]="{ width: 'min(640px, 96vw)' }">
    <div class="form-grid">
      <div class="field"><label>{{ 'proc.code' | t }}</label><input pInputText [(ngModel)]="sup.code" [disabled]="!!sup.id" class="mono" /></div>
      <div class="field"><label>{{ 'proc.name' | t }}</label><input pInputText [(ngModel)]="sup.name" /></div>
      <div class="field"><label>{{ 'proc.contact' | t }}</label><input pInputText [(ngModel)]="sup.contact" /></div>
      <div class="field"><label>{{ 'patient.phone' | t }}</label><input pInputText [(ngModel)]="sup.phone" /></div>
      <div class="field"><label>{{ 'patient.email' | t }}</label><input pInputText [(ngModel)]="sup.email" type="email" /></div>
      <div class="field"><label>{{ 'proc.leadTime' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="sup.leadTimeDays" [min]="0" [max]="365" /></div>
      <div class="field"><label>{{ 'proc.nif' | t }}</label><input pInputText [(ngModel)]="sup.nif" /></div>
      <div class="field"><label>{{ 'proc.stat' | t }}</label><input pInputText [(ngModel)]="sup.stat" /></div>
      <div class="field full"><label>{{ 'patient.address' | t }}</label><input pInputText [(ngModel)]="sup.address" /></div>
      @if (sup.id) { <div class="field full"><label class="chk"><p-checkbox [binary]="true" [(ngModel)]="sup.isActive" /> {{ 'proc.active' | t }}</label></div> }
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="supOpen.set(false)" />
      <p-button [label]="'common.save' | t" icon="pi pi-check" [disabled]="!sup.code?.trim() || !sup.name?.trim()" (onClick)="saveSupplier()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; }
    .hint { background: #eef6ef; border: 1px solid #cfe7d4; color: var(--brand-ink); padding: 10px 14px; border-radius: 12px; margin-bottom: 12px; gap: 10px; }
    .num { text-align: right; } .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; }
    tr.urgent td:nth-child(2) { box-shadow: inset 3px 0 0 var(--alert); }
    :host ::ng-deep .n { width: 90px; text-align: right; }
    .bar { height: 5px; background: var(--bg); border-radius: 4px; overflow: hidden; width: 90px; }
    .bar span { display: block; height: 100%; background: var(--brand); }
    .sup { display: flex; flex-direction: column; gap: 6px; }
    .sup.off { opacity: .55; }
    .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 8px; }
    .stats div { background: var(--bg); border-radius: 10px; padding: 6px 8px; display: flex; flex-direction: column; }
    .stats span { font-size: 11px; color: var(--ink-soft); } .stats b { font-size: 13px; color: var(--navy); }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class Procurement implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly router = inject(Router);
  readonly sev = sev;

  tab = sessionStorage.getItem('mhv.procTab') ?? 'sugg';
  readonly busy = signal(false);
  readonly coverage = signal(0);
  readonly sugg = signal<Sugg[]>([]);
  pick: Record<string, boolean> = {};
  qty: Record<string, number> = {};

  oStatus: string | null = null; oSupplier: string | null = null; oLate = false;
  readonly orders = signal<OrderRow[]>([]);
  readonly oTotal = signal(0); readonly oFirst = signal(0); readonly oLoading = signal(false);
  private lastO: TableLazyLoadEvent = { first: 0, rows: 20 };

  readonly invs = signal<InvRow[]>([]);
  readonly suppliers = signal<Supplier[]>([]);
  readonly activeSuppliers = computed(() => this.suppliers().filter((s) => s.isActive));
  readonly drugs = signal<{ drugId: string; name: string }[]>([]);
  readonly newOpen = signal(false); newSupplier: string | null = null; newDrug: string | null = null; newQty: number | null = null;
  readonly invOpen = signal(false); invDrugs: string[] = []; invNotes = '';
  readonly supOpen = signal(false);
  sup: Partial<Supplier> = {};

  readonly statusOpts = computed(() => { this.i18n.lang(); return ['draft', 'sent', 'partially_received', 'received', 'cancelled'].map((v) => ({ value: v, label: this.i18n.t(`proc.status.${v}`) })); });

  ngOnInit() { void this.reload(); }
  async reload() {
    await Promise.all([this.loadSugg(), this.loadSuppliers(), this.loadInvs(), this.loadOrders(this.lastO)]);
  }
  async loadSugg() {
    const s = await this.api.get<{ coverageDays: number; items: Sugg[] }>('/procurement/suggestions');
    this.coverage.set(s.coverageDays); this.sugg.set(s.items);
    this.pick = Object.fromEntries(s.items.map((x) => [x.drugId, !!x.supplierId]));
    this.qty = Object.fromEntries(s.items.map((x) => [x.drugId, x.suggestedQty]));
  }
  async loadSuppliers() { this.suppliers.set(await this.api.get<Supplier[]>('/procurement/suppliers', { all: true })); }
  async loadInvs() { this.invs.set((await this.api.get<Page<InvRow>>('/procurement/inventories', { pageSize: 50 })).data); }
  selectedAmount() { return this.sugg().filter((s) => this.pick[s.drugId]).reduce((a, s) => a + (this.qty[s.drugId] ?? 0) * (s.lastUnitCost ?? 0), 0); }
  selectedItems() { return this.sugg().filter((s) => this.pick[s.drugId] && (this.qty[s.drugId] ?? 0) > 0); }
  allChecked() { return this.sugg().length > 0 && this.sugg().every((s) => this.pick[s.drugId]); }
  checkAll(v: boolean) { for (const s of this.sugg()) this.pick[s.drugId] = v; }
  // compteur lu dans le gabarit : recalculé à chaque détection
  get selectedCountValue() { return this.selectedItems().length; }

  async createFromSuggestions() {
    const items = this.selectedItems();
    const bySup = new Map<string, Sugg[]>();
    for (const s of items) { if (!s.supplierId) continue; bySup.set(s.supplierId, [...(bySup.get(s.supplierId) ?? []), s]); }
    this.busy.set(true);
    try {
      let n = 0; let lastId = '';
      for (const [supplierId, list] of bySup) {
        const o = await this.api.post<{ id: string }>('/procurement/orders', {
          supplierId, fromSuggestions: false, lines: list.map((s) => ({ drugId: s.drugId, quantity: this.qty[s.drugId], unitCost: s.lastUnitCost ?? undefined })),
        });
        n++; lastId = o.id;
      }
      this.notify.ok(this.i18n.t('proc.createdOrders', { n }));
      if (n === 1) await this.open(lastId); else { this.tab = 'orders'; await this.reload(); }
    } finally { this.busy.set(false); }
  }

  refreshOrders() { this.oFirst.set(0); void this.loadOrders({ ...this.lastO, first: 0 }); }
  async loadOrders(e: TableLazyLoadEvent) {
    this.lastO = e; const pageSize = e.rows ?? 20; this.oLoading.set(true);
    try {
      const p = await this.api.get<Page<OrderRow>>('/procurement/orders', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, status: this.oStatus, supplierId: this.oSupplier, late: this.oLate || undefined });
      this.orders.set(p.data); this.oTotal.set(p.meta.total);
    } finally { this.oLoading.set(false); }
  }
  async open(id: string) { sessionStorage.setItem('mhv.procTab', this.tab); await this.router.navigate(['/procurement/orders', id]); }
  async createEmpty() {
    const o = await this.api.post<{ id: string }>('/procurement/orders', { supplierId: this.newSupplier, lines: [{ drugId: this.newDrug, quantity: this.newQty }] }).catch(() => null);
    this.newOpen.set(false);
    if (o) await this.open(o.id);
  }

  async startInventory() {
    const v = await this.api.post<{ id: string }>('/procurement/inventories', { drugIds: this.invDrugs.length ? this.invDrugs : undefined, notes: this.invNotes.trim() || undefined });
    this.invOpen.set(false); await this.router.navigate(['/procurement/inventories', v.id]);
  }

  editSupplier(s: Supplier | null) {
    this.sup = s ? { ...s } : { code: '', name: '', isActive: true, leadTimeDays: 7 };
    this.supOpen.set(true);
  }
  async saveSupplier() {
    const s = this.sup;
    const body = { name: s.name?.trim(), contact: s.contact || undefined, phone: s.phone || undefined, email: s.email || undefined, address: s.address || undefined,
      nif: s.nif || undefined, stat: s.stat || undefined, leadTimeDays: s.leadTimeDays ?? undefined };
    if (s.id) await this.api.patch(`/procurement/suppliers/${s.id}`, { ...body, isActive: s.isActive });
    else await this.api.post('/procurement/suppliers', { ...body, code: s.code?.trim().toUpperCase() });
    this.notify.ok(this.i18n.t('proc.supplierSaved')); this.supOpen.set(false); await this.loadSuppliers();
  }

  constructor() {
    // médicaments pour le choix d'un inventaire partiel
    void inject(Api).get<{ data: { drugId: string; name: string }[] }>('/pharmacy/stock', undefined, { silent: true }).then((s) => this.drugs.set(s.data)).catch(() => {});
  }
}
