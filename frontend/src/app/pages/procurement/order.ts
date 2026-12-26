import { Component, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ConfirmationService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { Checkbox } from 'primeng/checkbox';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer } from '../../shared/print';
import { isoDay } from '../patients/models';

interface OLine { id: string; drug: { id: string; code: string; name: string; unit: string }; ordered: number; received: number; remaining: number; unitCost: number; amount: number }
interface Order {
  id: string; orderNo: string; status: string; supplier: { id: string; code: string; name: string; email: string | null; phone: string | null; leadTimeDays: number | null };
  supplierReference: string | null; notes: string | null; orderedAt: string | null; expectedAt: string | null; late: boolean; totalAmount: number; receivedAmount: number;
  approval: { required: boolean; threshold: number; approvedBy: string | null; approvedAt: string | null }; createdBy: string; createdAt: string;
  lines: OLine[]; deliveries: { date: string; deliveryNote: string; drugLineId: string; batchNo: string; expiryDate: string; quantity: number; by: string }[];
  actions: { edit: boolean; approve: boolean; send: boolean; receive: boolean; close: boolean; cancel: boolean };
}
interface Draft { drugId: string; name: string; unit: string; quantity: number; unitCost: number | null }
interface RecLine { lineId: string; name: string; remaining: number; batchNo: string; expiryDate: Date | null; quantity: number; unitCost: number }

/** Bon de commande fournisseur : lignes, approbation, envoi, réceptions partielles, solde. */
@Component({
  selector: 'app-order',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputText, InputNumber, Select, DatePicker, Checkbox, Textarea, Skeleton, TPipe, ...FORMAT_PIPES],
  template: `
  @if (o(); as o) {
  <div class="page">
    <a routerLink="/procurement" class="back"><i class="pi pi-arrow-left"></i> {{ 'proc.title' | t }}</a>
    <div class="card head">
      <span class="icon-bubble lg teal"><i class="pi pi-truck"></i></span>
      <div class="id">
        <div class="row wrap"><h1 class="mono">{{ o.orderNo }}</h1><p-tag [severity]="sev(o.status)" [value]="'proc.status.' + o.status | t" />
          @if (o.late) { <span class="pill danger">{{ 'proc.late' | t }}</span> }
          @if (o.approval.required && !o.approval.approvedBy) { <span class="pill warn">{{ 'proc.needsApproval' | t }}</span> }</div>
        <div class="meta"><b>{{ o.supplier.name }}</b>@if (o.supplier.phone) { <span>{{ o.supplier.phone }}</span> }
          @if (o.expectedAt) { <span><i class="pi pi-calendar"></i> {{ 'proc.expectedAt' | t }} {{ o.expectedAt | d }}</span> }
          @if (o.approval.approvedBy) { <span><i class="pi pi-verified"></i> {{ o.approval.approvedBy }}</span> }
          <span class="muted">{{ o.createdBy }} · {{ o.createdAt | d }}</span></div>
      </div>
      <div class="acts">
        @if (o.status !== 'draft' && o.status !== 'cancelled') { <p-button icon="pi pi-print" [label]="'print.print' | t" severity="secondary" [outlined]="true" (onClick)="printer.open('purchase-order', o.id)" /> }
        @if (o.actions.cancel) { <p-button [label]="'proc.cancelOrder' | t" severity="danger" [text]="true" (onClick)="reasonFor.set('cancel')" /> }
        @if (o.actions.close) { <p-button [label]="'proc.closeOrder' | t" severity="secondary" [outlined]="true" (onClick)="reasonFor.set('close')" /> }
        @if (o.actions.approve && o.approval.required && auth.can('procurement:approve')) { <p-button [label]="'proc.approve' | t" icon="pi pi-verified" severity="success" (onClick)="approve()" /> }
        @if (o.actions.send) { <p-button [label]="'proc.send' | t" icon="pi pi-send" (onClick)="sendOpen.set(true)" [disabled]="!o.lines.length || dirty" /> }
        @if (o.actions.receive) { <p-button [label]="'proc.receive' | t" icon="pi pi-download" (onClick)="openReceive()" /> }
      </div>
    </div>
    @if (o.approval.required && !o.approval.approvedBy) { <div class="alert-strip"><i class="pi pi-info-circle"></i>{{ 'proc.approval' | t: { n: (o.approval.threshold | ar) } }}</div> }

    <div class="card flush">
      <table class="lines">
        <thead><tr><th>{{ 'pharm.drugs' | t }}</th><th class="num">{{ 'proc.ordered' | t }}</th><th class="num">{{ 'proc.received' | t }}</th><th class="num">{{ 'proc.unitCost' | t }}</th><th class="num">{{ 'proc.total' | t }}</th><th></th></tr></thead>
        <tbody>
          @if (o.actions.edit) {
            @for (l of draft; track l.drugId; let i = $index) {
              <tr><td><b>{{ l.name }}</b></td>
                <td class="num"><p-inputnumber locale="fr-FR" [(ngModel)]="l.quantity" [min]="1" inputStyleClass="n" (ngModelChange)="dirty = true" /></td><td class="num">—</td>
                <td class="num"><p-inputnumber locale="fr-FR" [(ngModel)]="l.unitCost" [min]="0" inputStyleClass="n" (ngModelChange)="dirty = true" /></td>
                <td class="num nowrap">{{ l.quantity * (l.unitCost ?? 0) | ar }}</td>
                <td><p-button icon="pi pi-trash" severity="danger" [text]="true" (onClick)="draft.splice(i, 1); dirty = true" /></td></tr>
            }
            <tr><td colspan="6"><div class="row">
              <p-select [options]="drugs()" [(ngModel)]="addPick" optionLabel="name" [filter]="true" filterBy="name,code" [placeholder]="'proc.addDrug' | t" appendTo="body" styleClass="grow" (onChange)="addDrug()" />
              <span class="grow"></span>
              <p-button [label]="'proc.saveLines' | t" icon="pi pi-save" [disabled]="!dirty" (onClick)="saveLines()" /></div></td></tr>
          } @else {
            @for (l of o.lines; track l.id) {
              <tr><td><b>{{ l.drug.name }}</b><span class="mono small muted" style="margin-left: 6px">{{ l.drug.code }}</span></td>
                <td class="num">{{ l.ordered }}</td>
                <td class="num">{{ l.received }} @if (l.remaining > 0 && o.status !== 'draft') { <div class="tiny muted">{{ 'proc.remaining' | t }} {{ l.remaining }}</div> }</td>
                <td class="num nowrap">{{ l.unitCost | ar }}</td><td class="num nowrap">{{ l.amount | ar }}</td><td></td></tr>
            }
          }
        </tbody>
        <tfoot><tr><td colspan="4" class="num"><b>{{ 'proc.total' | t }}</b></td><td class="num nowrap"><b>{{ (o.actions.edit ? draftTotal() : o.totalAmount) | ar }}</b></td><td></td></tr></tfoot>
      </table>
    </div>

    @if (o.deliveries.length) {
      <div class="card" style="margin-top: 14px">
        <div class="card-title"><h3><i class="pi pi-download"></i> {{ 'proc.deliveries' | t }}</h3></div>
        @for (d of o.deliveries; track $index) { <div class="line"><b class="mono">{{ d.deliveryNote }}</b><span>{{ d.date | d: true }}</span><span class="mono small">{{ d.batchNo }} · {{ d.expiryDate | d }}</span><span class="grow"></span><b>×{{ d.quantity }}</b><span class="muted small">{{ d.by }}</span></div> }
      </div>
    }
    @if (o.notes) { <div class="card small" style="margin-top: 14px"><b>{{ 'common.notes' | t }} :</b> {{ o.notes }}</div> }
  </div>

  <p-dialog [(visible)]="sendOpen" [modal]="true" [focusOnShow]="false" [header]="'proc.send' | t" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="stack">
      <div class="field"><label>{{ 'proc.expectedAt' | t }}</label><p-datepicker [(ngModel)]="expectedAt" dateFormat="dd/mm/yy" [minDate]="today" [showIcon]="true" appendTo="body" /></div>
      @if (o.supplier.email) { <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="emailSupplier" /> {{ 'proc.emailSupplier' | t }} <span class="muted small">({{ o.supplier.email }})</span></label> }
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="sendOpen.set(false)" /><p-button [label]="'proc.send' | t" icon="pi pi-send" (onClick)="send()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="recOpen" [modal]="true" [focusOnShow]="false" [header]="'proc.receive' | t" [style]="{ width: 'min(960px, 98vw)' }">
    <div class="field" style="max-width: 320px"><label>{{ 'proc.deliveryNote' | t }}</label><input pInputText [(ngModel)]="deliveryNote" /></div>
    <table class="rl">
      <thead><tr><th>{{ 'pharm.drugs' | t }}</th><th>{{ 'proc.batchNo' | t }}</th><th>{{ 'proc.expiry' | t }}</th><th>{{ 'proc.qtyReceived' | t }}</th><th>{{ 'proc.unitCost' | t }}</th></tr></thead>
      <tbody>
        @for (l of rec; track l.lineId) {
          <tr><td><b>{{ l.name }}</b><div class="tiny muted">{{ 'proc.remaining' | t }} {{ l.remaining }}</div></td>
            <td><input pInputText class="mono" [(ngModel)]="l.batchNo" /></td>
            <td><p-datepicker [(ngModel)]="l.expiryDate" dateFormat="dd/mm/yy" [minDate]="today" appendTo="body" /></td>
            <td><p-inputnumber locale="fr-FR" [(ngModel)]="l.quantity" [min]="0" [max]="l.remaining" inputStyleClass="n" /></td>
            <td><p-inputnumber locale="fr-FR" [(ngModel)]="l.unitCost" [min]="0" inputStyleClass="n" /></td></tr>
        }
      </tbody>
    </table>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="recOpen.set(false)" />
      <p-button [label]="'proc.receive' | t" icon="pi pi-check" [disabled]="!recValid()" [loading]="busy()" (onClick)="receive()" /></ng-template>
  </p-dialog>

  <p-dialog [visible]="!!reasonFor()" (visibleChange)="!$event && reasonFor.set(null)" [modal]="true" [header]="(reasonFor() === 'close' ? 'proc.closeOrder' : 'proc.cancelOrder') | t" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="field"><label for="f-or">{{ 'common.reason' | t }}</label><textarea id="f-or" pTextarea [(ngModel)]="reason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="reasonFor.set(null)" />
      <p-button [label]="'common.confirm' | t" severity="danger" [disabled]="reason.trim().length < 3" (onClick)="doReason()" /></ng-template>
  </p-dialog>
  } @else { <div class="page"><p-skeleton height="110px" styleClass="mb-3" /><p-skeleton height="300px" /></div> }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1 1 380px; min-width: 0; } .head h1 { font-size: 1.4rem; }
    .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .alert-strip { margin-bottom: 12px; align-items: center; }
    .lines { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    .lines th { text-align: left; font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-soft); padding: 10px 12px; border-bottom: 1px solid var(--line); background: #fafbfc; }
    .lines td { padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; }
    .lines tfoot td { border-bottom: 0; background: #fafbfc; }
    .num { text-align: right; } .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; }
    :host ::ng-deep .n { width: 100px; text-align: right; }
    .rl { width: 100%; border-collapse: collapse; margin-top: 12px; }
    .rl th { text-align: left; font-size: 11.5px; color: var(--ink-soft); text-transform: uppercase; padding: 6px; }
    .rl td { padding: 6px; vertical-align: middle; }
    :host ::ng-deep .rl .p-datepicker input { width: 120px; }
  `],
})
export class OrderPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmationService);
  readonly printer = inject(Printer);
  readonly sev = sev;
  readonly today = new Date();

  readonly o = signal<Order | null>(null);
  readonly busy = signal(false);
  readonly drugs = signal<{ drugId: string; name: string; unit: string }[]>([]);
  draft: Draft[] = [];
  dirty = false;
  addPick: { drugId: string; name: string; unit: string } | null = null;
  readonly sendOpen = signal(false); expectedAt: Date | null = null; emailSupplier = true;
  readonly recOpen = signal(false); deliveryNote = ''; rec: RecLine[] = [];
  readonly reasonFor = signal<'close' | 'cancel' | null>(null); reason = '';

  constructor() {
    effect(() => { const id = this.id(); untracked(() => void this.load(id)); });
    void this.api.get<{ data: { drugId: string; name: string; unit: string }[] }>('/pharmacy/stock', undefined, { silent: true }).then((s) => this.drugs.set(s.data)).catch(() => {});
  }

  async load(id = this.id()) {
    const o = await this.api.get<Order>(`/procurement/orders/${id}`);
    this.o.set(o);
    this.draft = o.lines.map((l) => ({ drugId: l.drug.id, name: l.drug.name, unit: l.drug.unit, quantity: l.ordered, unitCost: l.unitCost }));
    this.dirty = false;
    const lead = o.supplier.leadTimeDays ?? 7;
    this.expectedAt = new Date(Date.now() + lead * 86_400_000);
  }
  draftTotal() { return this.draft.reduce((a, l) => a + l.quantity * (l.unitCost ?? 0), 0); }
  addDrug() {
    const d = this.addPick; if (!d) return;
    if (!this.draft.some((l) => l.drugId === d.drugId)) { this.draft.push({ drugId: d.drugId, name: d.name, unit: d.unit, quantity: 1, unitCost: null }); this.dirty = true; }
    setTimeout(() => (this.addPick = null));
  }
  async saveLines() {
    await this.api.patch(`/procurement/orders/${this.id()}`, { lines: this.draft.map((l) => ({ drugId: l.drugId, quantity: l.quantity, unitCost: l.unitCost ?? undefined })) });
    this.notify.ok(this.i18n.t('proc.saved')); await this.load();
  }
  async approve() { await this.api.post(`/procurement/orders/${this.id()}/approve`, {}); this.notify.ok(this.i18n.t('proc.approved')); await this.load(); }
  async send() {
    await this.api.post(`/procurement/orders/${this.id()}/send`, { expectedAt: this.expectedAt ? isoDay(this.expectedAt) : undefined, emailSupplier: !!this.o()?.supplier.email && this.emailSupplier });
    this.sendOpen.set(false); this.notify.ok(this.i18n.t('proc.sent')); await this.load();
  }
  openReceive() {
    this.deliveryNote = '';
    this.rec = (this.o()?.lines ?? []).filter((l) => l.remaining > 0).map((l) => ({ lineId: l.id, name: l.drug.name, remaining: l.remaining, batchNo: '', expiryDate: null, quantity: l.remaining, unitCost: l.unitCost }));
    this.recOpen.set(true);
  }
  recValid() { const ls = this.rec.filter((l) => l.quantity > 0); return !!this.deliveryNote.trim() && ls.length > 0 && ls.every((l) => l.batchNo.trim() && l.expiryDate); }
  async receive() {
    this.busy.set(true);
    try {
      await this.api.post(`/procurement/orders/${this.id()}/receive`, {
        deliveryNote: this.deliveryNote.trim(),
        lines: this.rec.filter((l) => l.quantity > 0).map((l) => ({ lineId: l.lineId, batchNo: l.batchNo.trim(), expiryDate: isoDay(l.expiryDate!), quantity: l.quantity, unitCost: l.unitCost })),
      });
      this.recOpen.set(false); this.notify.ok(this.i18n.t('proc.receivedOk')); await this.load();
    } finally { this.busy.set(false); }
  }
  async doReason() {
    const what = this.reasonFor();
    await this.api.post(`/procurement/orders/${this.id()}/${what}`, { reason: this.reason.trim() });
    this.reasonFor.set(null); this.reason = '';
    this.notify.ok(this.i18n.t(what === 'close' ? 'proc.closed' : 'proc.cancelled')); await this.load();
  }
}
