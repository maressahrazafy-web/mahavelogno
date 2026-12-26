import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ConfirmationService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputNumber } from 'primeng/inputnumber';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer } from '../../shared/print';

interface DLine {
  id: string; drug: { id: string; code: string; name: string; dci: string; unit: string }; batchNo: string; expiryDate: string;
  quantity: number; returned: number; unitPrice: number; amount: number; substitutedFrom: string | { name: string } | null; posology: { text: string } | null;
}
interface Dsp {
  id: string; dispensationNo: string; status: string; preparedAt: string; dispensedAt: string | null; reservedUntil: string | null; counterSale: boolean;
  patient: { id: string; patientNo: string; name: string; age: number; sex: string } | null;
  prescription: { id: string; prescriptionNo: string; status: string; prescriber: string } | null; pharmacist: string; overrideReason: string | null; notes: string | null;
  invoice: { id: string; invoiceNo: string; status: string; total: number; patientShare: number; amountPaid: number; balance: number } | null;
  lines: DLine[]; total: number;
}

/** Délivrance : remise au patient (après paiement), annulation, retour de médicaments. */
@Component({
  selector: 'app-dispensation',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputNumber, Textarea, Skeleton, TPipe, ...FORMAT_PIPES],
  template: `
  @if (d(); as d) {
  <div class="page">
    <a routerLink="/pharmacy" class="back"><i class="pi pi-arrow-left"></i> {{ 'pharm.title' | t }}</a>
    <div class="card head">
      <span class="icon-bubble lg teal"><i class="pi pi-shopping-bag"></i></span>
      <div class="id">
        <div class="row wrap"><h1 class="mono">{{ d.dispensationNo }}</h1><p-tag [severity]="sev(d.status)" [value]="'pharm.status.' + d.status | t" /></div>
        <div class="meta">
          @if (d.patient) { <b>{{ d.patient.name }}</b><span class="mono">{{ d.patient.patientNo }}</span> }
          @if (d.prescription) { <a [routerLink]="['/pharmacy/prescriptions', d.prescription.id]" class="mono">{{ d.prescription.prescriptionNo }}</a><span>{{ d.prescription.prescriber }}</span> }
          @else { <span>{{ 'pharm.counterSale' | t }}</span> }
          <span><i class="pi pi-user"></i> {{ d.pharmacist }}</span>
          <span><i class="pi pi-clock"></i> {{ (d.dispensedAt ?? d.preparedAt) | d: true }}</span>
        </div>
      </div>
      <div class="acts">
        @if (d.prescription && auth.can('documents:read', 'pharmacy:read')) { <p-button icon="pi pi-print" [label]="'rx.title' | t" severity="secondary" [outlined]="true" (onClick)="printer.open('prescription', d.prescription.id)" /> }
        @if (canCancel()) { <p-button [label]="'pharm.cancel' | t" icon="pi pi-times" severity="danger" [text]="true" (onClick)="cancelOpen.set(true)" /> }
        @if (d.status === 'dispensed' && auth.can('pharmacy:dispense')) { <p-button [label]="'pharm.returns' | t" icon="pi pi-replay" severity="secondary" [outlined]="true" (onClick)="openReturns()" /> }
        @if (d.status === 'prepared' && auth.can('pharmacy:dispense')) { <p-button [label]="'pharm.deliver' | t" icon="pi pi-check" [loading]="busy()" (onClick)="deliver()" /> }
      </div>
    </div>

    @if (d.status === 'awaiting_payment') {
      <div class="alert-strip pay"><i class="pi pi-wallet"></i><div class="grow"><b>{{ 'pharm.awaitingPay' | t }}</b>
        @if (d.invoice) { <div class="small">{{ 'pharm.invoice' | t }} <span class="mono">{{ d.invoice.invoiceNo }}</span> · {{ 'bill.balance' | t }} <b>{{ d.invoice.balance | ar }}</b></div> }</div>
        @if (d.invoice && auth.can('billing:read')) { <p-button size="small" [label]="'bill.pay' | t" icon="pi pi-wallet" [routerLink]="['/billing/invoices', d.invoice.id]" /> }
        <p-button size="small" icon="pi pi-refresh" severity="secondary" [text]="true" (onClick)="load()" />
      </div>
    }
    @if (d.overrideReason) { <div class="alert-strip danger"><i class="pi pi-exclamation-triangle"></i>{{ d.overrideReason }}</div> }

    <div class="card flush">
      <table class="lines">
        <thead><tr><th>{{ 'pharm.drugs' | t }}</th><th>{{ 'pharm.batch' | t }}</th><th class="num">{{ 'bill.qty' | t }}</th><th class="num">{{ 'pharm.unitPrice' | t }}</th><th class="num">{{ 'pharm.amount' | t }}</th></tr></thead>
        <tbody>
          @for (l of d.lines; track l.id) {
            <tr><td><b>{{ l.drug.name }}</b>@if (l.substitutedFrom) { <span class="pill">{{ 'pharm.substitute' | t }}</span> }
                @if (l.posology) { <div class="small muted">{{ l.posology.text }}</div> }</td>
              <td class="small"><span class="mono">{{ l.batchNo }}</span><div class="muted">{{ l.expiryDate | d }}</div></td>
              <td class="num">{{ l.quantity }} @if (l.returned) { <div class="tiny flag">−{{ l.returned }}</div> }</td>
              <td class="num nowrap">{{ l.unitPrice | ar }}</td><td class="num nowrap">{{ l.amount | ar }}</td></tr>
          }
        </tbody>
        <tfoot><tr><td colspan="4" class="num"><b>{{ 'common.total' | t }}</b></td><td class="num nowrap"><b>{{ d.total | ar }}</b></td></tr></tfoot>
      </table>
    </div>
    @if (d.invoice) {
      <div class="card inv"><i class="pi pi-receipt"></i><span>{{ 'pharm.invoice' | t }} <b class="mono">{{ d.invoice.invoiceNo }}</b></span>
        <p-tag [severity]="sev(d.invoice.status)" [value]="'bill.status.' + d.invoice.status | t" />
        <span class="grow"></span><span class="small muted">{{ 'bill.patientShare' | t }} {{ d.invoice.patientShare | ar }} · {{ 'bill.paid' | t }} {{ d.invoice.amountPaid | ar }}</span>
        @if (auth.can('billing:read')) { <a [routerLink]="['/billing/invoices', d.invoice.id]">{{ 'common.open' | t }} →</a> }
      </div>
    }
  </div>

  <p-dialog [(visible)]="cancelOpen" [modal]="true" [header]="'pharm.cancel' | t" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="field"><label for="f-c">{{ 'consult.cancelReason' | t }}</label><textarea id="f-c" pTextarea [(ngModel)]="reason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="cancelOpen.set(false)" /><p-button [label]="'common.confirm' | t" severity="danger" [disabled]="reason.trim().length < 3" (onClick)="doCancel()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="returnOpen" [modal]="true" [header]="'pharm.returns' | t" [style]="{ width: 'min(620px, 96vw)' }">
    <div class="stack">
      @for (l of d.lines; track l.id; let i = $index) {
        <div class="row"><span class="grow"><b>{{ l.drug.name }}</b> <span class="muted small">({{ l.quantity - l.returned }})</span></span>
          <p-inputnumber locale="fr-FR" [(ngModel)]="ret[i]" [min]="0" [max]="l.quantity - l.returned" [showButtons]="true" inputStyleClass="qty" /></div>
      }
      <div class="field"><label for="f-r">{{ 'common.reason' | t }}</label><textarea id="f-r" pTextarea [(ngModel)]="reason" rows="2"></textarea></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="returnOpen.set(false)" />
      <p-button [label]="'common.save' | t" [disabled]="reason.trim().length < 3 || !retTotal()" (onClick)="doReturn()" /></ng-template>
  </p-dialog>
  } @else { <div class="page"><p-skeleton height="110px" styleClass="mb-3" /><p-skeleton height="300px" /></div> }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1 1 380px; min-width: 0; } .head h1 { font-size: 1.4rem; }
    .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .meta a { color: var(--brand); }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .alert-strip { margin-bottom: 12px; align-items: center; }
    .alert-strip.pay { background: #fff7ed; border-color: #fed7aa; color: #9a3412; }
    .lines { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    .lines th { text-align: left; font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-soft); padding: 10px 12px; border-bottom: 1px solid var(--line); background: #fafbfc; }
    .lines td { padding: 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
    .lines tfoot td { border-bottom: 0; background: #fafbfc; }
    .num { text-align: right; } .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; }
    .inv { display: flex; gap: 12px; align-items: center; margin-top: 14px; flex-wrap: wrap; }
    .inv a { color: var(--brand); font-weight: 600; text-decoration: none; }
    :host ::ng-deep .qty { width: 64px; text-align: center; }
  `],
})
export class DispensationPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmationService);
  readonly printer = inject(Printer);
  readonly sev = sev;

  readonly d = signal<Dsp | null>(null);
  readonly busy = signal(false);
  readonly cancelOpen = signal(false);
  readonly returnOpen = signal(false);
  reason = '';
  ret: number[] = [];
  readonly canCancel = computed(() => ['prepared', 'awaiting_payment'].includes(this.d()?.status ?? '') && this.auth.can('pharmacy:dispense'));

  constructor() { effect(() => { const id = this.id(); untracked(() => void this.load(id)); }); }
  async load(id = this.id()) { this.d.set(await this.api.get<Dsp>(`/pharmacy/dispensations/${id}`)); }

  async deliver() {
    this.busy.set(true);
    try { await this.api.post(`/pharmacy/dispensations/${this.id()}/deliver`, {}); this.notify.ok(this.i18n.t('pharm.delivered')); await this.load(); }
    finally { this.busy.set(false); }
  }
  async doCancel() {
    await this.api.patch(`/pharmacy/dispensations/${this.id()}/cancel`, { reason: this.reason.trim() });
    this.cancelOpen.set(false); this.reason = ''; this.notify.ok(this.i18n.t('pharm.cancelled')); await this.load();
  }
  openReturns() { this.ret = (this.d()?.lines ?? []).map(() => 0); this.reason = ''; this.returnOpen.set(true); }
  retTotal() { return this.ret.reduce((a, b) => a + (b ?? 0), 0); }
  async doReturn() {
    const d = this.d(); if (!d) return;
    const lines = d.lines.flatMap((l, i) => (this.ret[i] ?? 0) > 0 ? [{ dispensationLineId: l.id, quantity: this.ret[i] }] : []);
    await this.api.post(`/pharmacy/dispensations/${this.id()}/returns`, { lines, reason: this.reason.trim() });
    this.returnOpen.set(false); this.notify.ok(this.i18n.t('pharm.returned')); await this.load();
  }
}
