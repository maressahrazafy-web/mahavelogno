import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer } from '../../shared/print';
import { CashSessionService } from './session';
import { methodIcon } from './billing';

interface Payment { id: string; receiptNo: string; method: string; amount: number; refunded: number; status: string; paidAt: string; payerPhone: string | null; providerRef: string | null; receivedBy: string }
interface Invoice {
  id: string; invoiceNo: string; status: string; issuedAt: string; cancelledAt: string | null; cancelReason: string | null; notes: string | null;
  patient: { id: string; patientNo: string; name: string; phone: string | null }; insurance: { insurer: string; policyNo: string; coveragePct: number } | null;
  lines: { id: string; type: string; typeLabel: string; description: string; quantity: number; unitPrice: number; lineTotal: number }[];
  subtotal: number; discountAmount: number; discountReason: string | null; total: number; insurerShare: number; patientShare: number; amountPaid: number; balance: number;
  payments: Payment[]; dispensations: { id: string; dispensationNo: string; status: string }[]; createdBy: string;
}
const METHODS = ['cash', 'mvola', 'orange_money', 'airtel_money', 'card', 'bank_transfer', 'cheque'] as const;
const PREFIX: Record<string, string[]> = { mvola: ['034', '038'], orange_money: ['032', '037'], airtel_money: ['033'] };

/** Facture : détail, encaissement (espèces avec rendu de monnaie, mobile money), reçus, remise, remboursement. */
@Component({
  selector: 'app-invoice',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputText, InputNumber, Select, Textarea, Skeleton, TPipe, ...FORMAT_PIPES],
  template: `
  @if (inv(); as v) {
  <div class="page">
    <a routerLink="/billing" class="back"><i class="pi pi-arrow-left"></i> {{ 'bill.title' | t }}</a>
    <div class="card head">
      <span class="icon-bubble lg"><i class="pi pi-receipt"></i></span>
      <div class="id">
        <div class="row wrap"><h1 class="mono">{{ v.invoiceNo }}</h1><p-tag [severity]="sev(v.status)" [value]="'bill.status.' + v.status | t" /></div>
        <div class="meta">
          @if (auth.can('patients:read')) { <a [routerLink]="['/patients', v.patient.id]"><b>{{ v.patient.name }}</b></a> } @else { <b>{{ v.patient.name }}</b> }
          <span class="mono">{{ v.patient.patientNo }}</span>@if (v.patient.phone) { <span>{{ v.patient.phone | phone }}</span> }
          <span><i class="pi pi-clock"></i> {{ v.issuedAt | d: true }}</span>
          @if (v.insurance) { <span class="pill ok"><i class="pi pi-shield"></i>{{ v.insurance.insurer }} · {{ v.insurance.coveragePct }} %</span> }
        </div>
      </div>
      <div class="acts">
        <p-button icon="pi pi-print" [label]="'bill.printInvoice' | t" severity="secondary" [outlined]="true" (onClick)="printer.open('invoice', v.id)" />
        @if (canEdit() && auth.can('billing:discount')) {
          <p-button [label]="'bill.applyDiscount' | t" icon="pi pi-percentage" severity="secondary" [text]="true" (onClick)="discOpen.set(true)" />
          <p-button [label]="'bill.cancelInvoice' | t" severity="danger" [text]="true" (onClick)="cancelOpen.set(true)" />
        }
        @if (v.balance > 0 && v.status !== 'cancelled' && auth.can('billing:pay')) { <p-button [label]="'bill.pay' | t" icon="pi pi-wallet" (onClick)="openPay()" /> }
      </div>
    </div>
    @if (v.cancelReason) { <div class="alert-strip danger"><i class="pi pi-ban"></i>{{ v.cancelReason }}</div> }

    <div class="layout">
      <div class="card flush">
        <table class="lines">
          <thead><tr><th>{{ 'bill.description' | t }}</th><th class="num">{{ 'bill.qty' | t }}</th><th class="num">{{ 'pharm.unitPrice' | t }}</th><th class="num">{{ 'pharm.amount' | t }}</th></tr></thead>
          <tbody>@for (l of v.lines; track l.id) { <tr><td>{{ l.description }}<div class="tiny muted">{{ l.typeLabel }}</div></td><td class="num">{{ l.quantity }}</td>
            <td class="num nowrap">{{ l.unitPrice | ar }}</td><td class="num nowrap">{{ l.lineTotal | ar }}</td></tr> }</tbody>
        </table>
        <div class="totals">
          <div><span>{{ 'bill.subtotal' | t }}</span><b>{{ v.subtotal | ar }}</b></div>
          @if (v.discountAmount) { <div><span>{{ 'bill.discount' | t }} @if (v.discountReason) { <span class="muted small">({{ v.discountReason }})</span> }</span><b>−{{ v.discountAmount | ar }}</b></div> }
          <div class="tot"><span>{{ 'bill.total' | t }}</span><b>{{ v.total | ar }}</b></div>
          @if (v.insurerShare) { <div><span>{{ 'bill.insurerShare' | t }}</span><b>{{ v.insurerShare | ar }}</b></div> }
          <div><span>{{ 'bill.patientShare' | t }}</span><b>{{ v.patientShare | ar }}</b></div>
          <div><span>{{ 'bill.paid' | t }}</span><b>{{ v.amountPaid | ar }}</b></div>
          <div class="bal" [class.zero]="v.balance <= 0"><span>{{ 'bill.balance' | t }}</span><b>{{ v.balance | ar }}</b></div>
        </div>
      </div>

      <aside class="side">
        <div class="card">
          <div class="card-title"><h3><i class="pi pi-wallet"></i> {{ 'bill.payments' | t }}</h3></div>
          @for (p of v.payments; track p.id) {
            <div class="pay">
              <div class="row"><i class="pi {{ methodIcon(p.method) }}"></i><b class="grow">{{ 'bill.methods.' + p.method | t }}</b><b>{{ p.amount | ar }}</b></div>
              <div class="tiny muted"><span class="mono">{{ p.receiptNo }}</span> · {{ p.paidAt | d: true }} · {{ p.receivedBy }}</div>
              @if (p.payerPhone) { <div class="tiny muted">{{ p.payerPhone | phone }} · <span class="mono">{{ p.providerRef }}</span></div> }
              @if (p.refunded) { <div class="tiny flag">{{ 'bill.refunds' | t }} : {{ p.refunded | ar }}</div> }
              <div class="row">
                <p-button size="small" icon="pi pi-print" [label]="'bill.receipt' | t" [text]="true" (onClick)="printer.open('receipt', p.id)" />
                @if (auth.can('billing:refund') && p.amount - p.refunded > 0) { <p-button size="small" [label]="'bill.refund' | t" severity="danger" [text]="true" (onClick)="openRefund(p)" /> }
              </div>
            </div>
          } @empty { <div class="muted small">{{ 'common.none' | t }}</div> }
        </div>
        @if (v.dispensations.length) {
          <div class="card"><div class="card-title"><h3><i class="pi pi-shopping-bag"></i> {{ 'bill.dispensationsLinked' | t }}</h3></div>
            @for (d of v.dispensations; track d.id) { <div class="row"><span class="mono grow">{{ d.dispensationNo }}</span><p-tag [severity]="sev(d.status)" [value]="'pharm.status.' + d.status | t" /></div> }</div>
        }
      </aside>
    </div>
  </div>

  <!-- Encaissement -->
  <p-dialog [(visible)]="payOpen" [modal]="true" [header]="('bill.payTitle' | t) + ' · ' + v.invoiceNo" [style]="{ width: 'min(560px, 96vw)' }">
    @if (!cash.current()) { <div class="alert-strip"><i class="pi pi-lock"></i>{{ 'bill.needSession' | t }}</div> }
    @else {
      <div class="methods">
        @for (m of methods; track m) {
          <button type="button" class="m" [class.on]="method === m" (click)="method = m"><i class="pi {{ methodIcon(m) }}"></i>{{ 'bill.methods.' + m | t }}</button>
        }
      </div>
      <div class="form-grid" style="margin-top: 14px">
        <div class="field"><label>{{ 'bill.amount' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="amount" [min]="1" [max]="v.balance" suffix=" Ar" /></div>
        @if (method === 'cash') {
          <div class="field"><label>{{ 'bill.tendered' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="tendered" [min]="0" suffix=" Ar" /></div>
          @if ((tendered ?? 0) >= (amount ?? 0) && tendered) { <div class="field full change">{{ 'bill.change' | t }} : <b>{{ (tendered ?? 0) - (amount ?? 0) | ar }}</b></div> }
        }
        @if (isMobile()) {
          <div class="field"><label>{{ 'bill.payerPhone' | t }}</label><input pInputText [(ngModel)]="payerPhone" inputmode="tel" placeholder="034 12 345 67" />
            <span class="hint">{{ 'bill.prefixes' | t: { p: prefixes() } }}</span></div>
          <div class="field"><label>{{ 'bill.providerRef' | t }}</label><input pInputText class="mono" [(ngModel)]="providerRef" /></div>
        }
        @if (method === 'card' || method === 'bank_transfer' || method === 'cheque') {
          <div class="field full"><label>{{ 'bill.providerRef' | t }}</label><input pInputText class="mono" [(ngModel)]="providerRef" /></div>
        }
      </div>
    }
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="payOpen.set(false)" />
      <p-button [label]="'bill.pay' | t" icon="pi pi-check" [disabled]="!payValid()" [loading]="busy()" (onClick)="pay()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="discOpen" [modal]="true" [header]="'bill.applyDiscount' | t" [style]="{ width: 'min(420px, 96vw)' }">
    <div class="stack"><div class="field"><label>{{ 'bill.discount' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="discPct" [min]="0" [max]="100" suffix=" %" /></div>
      <div class="field"><label>{{ 'bill.discountReason' | t }}</label><input pInputText [(ngModel)]="reason" /></div></div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="discOpen.set(false)" />
      <p-button [label]="'common.confirm' | t" [disabled]="discPct === null || reason.trim().length < 3" (onClick)="discount()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="cancelOpen" [modal]="true" [header]="'bill.cancelInvoice' | t" [style]="{ width: 'min(420px, 96vw)' }">
    <div class="field"><label for="f-ci">{{ 'common.reason' | t }}</label><textarea id="f-ci" pTextarea [(ngModel)]="reason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="cancelOpen.set(false)" />
      <p-button [label]="'common.confirm' | t" severity="danger" [disabled]="reason.trim().length < 3" (onClick)="cancel()" /></ng-template>
  </p-dialog>

  <p-dialog [visible]="!!refundFor()" (visibleChange)="!$event && refundFor.set(null)" [modal]="true" [header]="('bill.refund' | t) + ' · ' + (refundFor()?.receiptNo ?? '')" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="stack">
      <div class="field"><label>{{ 'bill.amount' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="refundAmount" [min]="1" [max]="(refundFor()?.amount ?? 0) - (refundFor()?.refunded ?? 0)" suffix=" Ar" /></div>
      <div class="field"><label>{{ 'bill.method' | t }}</label><p-select [options]="methodOpts()" [(ngModel)]="refundMethod" optionLabel="label" optionValue="value" appendTo="body" /></div>
      <div class="field"><label>{{ 'common.reason' | t }}</label><textarea pTextarea [(ngModel)]="reason" rows="2"></textarea></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="refundFor.set(null)" />
      <p-button [label]="'bill.refund' | t" severity="danger" [disabled]="!refundAmount || reason.trim().length < 3" (onClick)="refund()" /></ng-template>
  </p-dialog>
  } @else { <div class="page"><p-skeleton height="110px" styleClass="mb-3" /><p-skeleton height="300px" /></div> }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1 1 380px; min-width: 0; } .head h1 { font-size: 1.4rem; }
    .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .meta a { color: var(--ink); text-decoration: none; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .alert-strip { margin-bottom: 12px; align-items: center; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; gap: 18px; align-items: start; }
    @media (max-width: 1100px) { .layout { grid-template-columns: minmax(0, 1fr); } }
    .side { display: flex; flex-direction: column; gap: 16px; }
    .lines { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    .lines th { text-align: left; font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-soft); padding: 10px 14px; border-bottom: 1px solid var(--line); background: #fafbfc; }
    .lines td { padding: 10px 14px; border-bottom: 1px solid var(--line); }
    .num { text-align: right; } .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; margin-top: 2px; }
    .totals { padding: 12px 18px 18px; display: flex; flex-direction: column; gap: 6px; max-width: 380px; margin-left: auto; }
    .totals div { display: flex; justify-content: space-between; gap: 14px; }
    .totals .tot { border-top: 1px solid var(--line); padding-top: 6px; font-size: 1.05rem; }
    .totals .bal { font-size: 1.2rem; color: var(--danger); border-top: 2px solid var(--line); padding-top: 8px; }
    .totals .bal.zero { color: var(--brand); }
    .pay { padding: 10px 0; border-bottom: 1px dashed var(--line); } .pay:last-child { border-bottom: 0; }
    .pay .pi { color: var(--brand); }
    .methods { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
    @media (max-width: 560px) { .methods { grid-template-columns: repeat(2, 1fr); } }
    .m { all: unset; box-sizing: border-box; cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 12px 6px; border: 1px solid var(--line); border-radius: 12px; font-size: 12.5px; font-weight: 600; text-align: center; }
    .m .pi { font-size: 1.2rem; color: var(--ink-soft); }
    .m.on { border-color: var(--brand); background: color-mix(in srgb, var(--brand) 8%, white); color: var(--brand-ink); box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 15%, white); }
    .m.on .pi { color: var(--brand); }
    .m:focus-visible { outline: 2px solid var(--brand); }
    .change { font-size: 1.15rem; color: var(--brand-ink); background: #ecf7ee; padding: 10px 14px; border-radius: 10px; }
  `],
})
export class InvoicePage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly printer = inject(Printer);
  readonly cash = inject(CashSessionService);
  readonly sev = sev;
  readonly methodIcon = methodIcon;
  readonly methods = METHODS;

  readonly inv = signal<Invoice | null>(null);
  readonly busy = signal(false);
  readonly canEdit = computed(() => ['issued', 'draft'].includes(this.inv()?.status ?? '') && (this.inv()?.amountPaid ?? 0) === 0);
  readonly payOpen = signal(false);
  method: string = 'cash'; amount: number | null = null; tendered: number | null = null; payerPhone = ''; providerRef = '';
  private idemKey = '';
  readonly discOpen = signal(false); discPct: number | null = null;
  readonly cancelOpen = signal(false); reason = '';
  readonly refundFor = signal<Payment | null>(null); refundAmount: number | null = null; refundMethod = 'cash';
  readonly methodOpts = computed(() => { this.i18n.lang(); return METHODS.map((m) => ({ value: m, label: this.i18n.t(`bill.methods.${m}`) })); });

  constructor() { effect(() => { const id = this.id(); untracked(() => void this.load(id)); }); }
  async load(id = this.id()) { this.inv.set(await this.api.get<Invoice>(`/billing/invoices/${id}`)); }

  isMobile() { return ['mvola', 'orange_money', 'airtel_money'].includes(this.method); }
  prefixes() { return (PREFIX[this.method] ?? []).join(', '); }
  async openPay() {
    if (this.auth.can('billing:pay')) await this.cash.refresh();
    const v = this.inv(); this.method = 'cash'; this.amount = v?.balance ?? null; this.tendered = null; this.payerPhone = v?.patient.phone ?? ''; this.providerRef = '';
    this.idemKey = crypto.randomUUID();
    this.payOpen.set(true);
  }
  payValid() {
    if (!this.cash.current() || !this.amount || this.amount <= 0) return false;
    if (this.method === 'cash' && this.tendered && this.tendered < this.amount) return false;
    if (this.isMobile()) {
      const d = this.payerPhone.replace(/\D/g, '').replace(/^261/, '0');
      if (!PREFIX[this.method].some((p) => d.startsWith(p)) || d.length !== 10 || this.providerRef.trim().length < 4) return false;
    }
    return true;
  }
  async pay() {
    this.busy.set(true);
    try {
      const r = await this.api.post<{ receipt: { id: string; receiptNo: string; change: number | null } }>(`/billing/invoices/${this.id()}/payments`, {
        method: this.method, amount: this.amount, amountTendered: this.method === 'cash' && this.tendered ? this.tendered : undefined,
        payerPhone: this.isMobile() ? this.payerPhone.trim() : undefined, providerRef: this.method !== 'cash' && this.providerRef.trim() ? this.providerRef.trim() : undefined,
      }, { headers: { 'Idempotency-Key': this.idemKey } });
      this.payOpen.set(false);
      this.notify.ok(this.i18n.t('bill.payOk', { no: r.receipt.receiptNo }));
      void this.printer.open('receipt', r.receipt.id);
      await Promise.all([this.load(), this.cash.refresh()]);
    } finally { this.busy.set(false); }
  }
  async discount() {
    await this.api.patch(`/billing/invoices/${this.id()}/discount`, { discountPct: this.discPct, reason: this.reason.trim() });
    this.discOpen.set(false); this.reason = ''; this.notify.ok(this.i18n.t('bill.discountOk')); await this.load();
  }
  async cancel() {
    await this.api.patch(`/billing/invoices/${this.id()}/cancel`, { reason: this.reason.trim() });
    this.cancelOpen.set(false); this.reason = ''; this.notify.ok(this.i18n.t('bill.cancelled')); await this.load();
  }
  openRefund(p: Payment) { this.refundAmount = p.amount - p.refunded; this.refundMethod = p.method; this.reason = ''; this.refundFor.set(p); }
  async refund() {
    const p = this.refundFor(); if (!p) return;
    await this.api.post(`/billing/payments/${p.id}/refund`, { amount: this.refundAmount, reason: this.reason.trim(), method: this.refundMethod });
    this.refundFor.set(null); this.notify.ok(this.i18n.t('bill.refunded')); await this.load();
  }
}
