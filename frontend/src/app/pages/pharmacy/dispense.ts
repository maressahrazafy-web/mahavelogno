import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { CurrentPatient } from '../../core/current-patient';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';

interface Line {
  prescriptionLineId: string;
  drug: { id: string; code: string; name: string; dci: string; form: string; unit: string; unitPrice: number };
  posology: { text: string }; prescribed: number; dispensed: number; remaining: number; inStock: number; enough: boolean; isSubstitutable: boolean;
  prescriberOverride: string | null; proposal: { batchId: string; batchNo: string; expiryDate: string; take: number; warning: string | null }[];
  substitutes: { id: string; code: string; name: string; inStock: number }[];
}
interface Rx {
  id: string; prescriptionNo: string; status: string; issuedAt: string; validUntil: string | null; expired: boolean; notes: string | null; canDispense: boolean;
  patient: { id: string; patientNo: string; name: string; age: number; sex: string; allergies: string[] }; prescriber: string;
  preparedDispensation: { id: string } | null; lines: Line[];
}
interface Alert { level: string; type: string; message: string }

/** Préparation d'une délivrance : quantités, lots proposés (premier périmé, premier sorti), génériques. */
@Component({
  selector: 'app-dispense',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputNumber, Select, Textarea, Skeleton, TPipe, ...FORMAT_PIPES],
  template: `
  @if (rx(); as rx) {
  <div class="page">
    <a routerLink="/pharmacy" class="back"><i class="pi pi-arrow-left"></i> {{ 'pharm.title' | t }}</a>
    <div class="card head">
      <span class="icon-bubble lg"><i class="pi pi-file"></i></span>
      <div class="id">
        <div class="row wrap"><h1 class="mono">{{ rx.prescriptionNo }}</h1>
          <p-tag [severity]="sev(rx.expired ? 'expired' : rx.status)" [value]="'pharm.rxStatus.' + (rx.expired ? 'expired' : rx.status) | t" /></div>
        <div class="meta">
          <b>{{ rx.patient.name }}</b><span class="mono">{{ rx.patient.patientNo }}</span>
          <span>{{ rx.patient.age }} {{ 'common.years' | t }}</span>
          <span><i class="pi pi-user-edit"></i> {{ rx.prescriber }}</span>
          <span><i class="pi pi-clock"></i> {{ rx.issuedAt | d }}</span>
          @if (rx.validUntil) { <span>{{ 'rx.validUntil' | t }} {{ rx.validUntil | d }}</span> }
        </div>
      </div>
    </div>

    @if (rx.patient.allergies.length) {
      <div class="alert-strip danger"><i class="pi pi-exclamation-triangle"></i><b>{{ 'consult.allergyAlert' | t }} :</b>
        @for (a of rx.patient.allergies; track a) { <span class="pill danger">{{ a }}</span> }</div>
    }
    @if (rx.notes) { <div class="alert-strip info"><i class="pi pi-comment"></i>{{ rx.notes }}</div> }
    @if (rx.expired) { <div class="alert-strip danger"><i class="pi pi-ban"></i>{{ 'pharm.expired' | t }}</div> }
    @else if (!rx.canDispense) { <div class="alert-strip info"><i class="pi pi-check"></i>{{ 'pharm.nothingToServe' | t }}</div> }

    <div class="card flush">
      <table class="lines">
        <thead><tr>
          <th>{{ 'pharm.drugs' | t }}</th><th class="num">{{ 'pharm.prescribed' | t }}</th><th class="num">{{ 'pharm.dispensed' | t }}</th>
          <th class="num">{{ 'pharm.inStock' | t }}</th><th>{{ 'pharm.toGive' | t }}</th><th>{{ 'pharm.batch' | t }}</th><th class="num">{{ 'pharm.amount' | t }}</th>
        </tr></thead>
        <tbody>
          @for (l of rx.lines; track l.prescriptionLineId; let i = $index) {
            <tr [class.done]="l.remaining <= 0" [class.short]="l.remaining > 0 && !l.enough">
              <td>
                <b>{{ l.drug.name }}</b><span class="muted small dci">{{ l.drug.dci }}</span>
                <div class="small">{{ l.posology.text }}</div>
                @if (l.prescriberOverride) { <div class="small flag"><i class="pi pi-exclamation-triangle"></i> {{ l.prescriberOverride }}</div> }
                @if (l.substitutes.length && l.remaining > 0) {
                  <div class="subst"><span class="small muted">{{ 'pharm.substitute' | t }} :</span>
                    <p-select [options]="substOpts(l)" [(ngModel)]="subst[i]" optionLabel="label" optionValue="value" [showClear]="true" size="small" appendTo="body" [placeholder]="l.drug.name" (onChange)="recalc()" />
                  </div>
                }
              </td>
              <td class="num">{{ l.prescribed }}</td>
              <td class="num">{{ l.dispensed }}</td>
              <td class="num" [class.flag]="!l.enough">{{ stockOf(l, i) }}</td>
              <td>@if (l.remaining > 0 && rx.canDispense) {
                <p-inputnumber locale="fr-FR" [(ngModel)]="qty[i]" [min]="0" [max]="Math.min(l.remaining, stockOf(l, i))" [showButtons]="true" buttonLayout="horizontal" incrementButtonIcon="pi pi-plus" decrementButtonIcon="pi pi-minus" inputStyleClass="qty" (onInput)="recalc()" (ngModelChange)="recalc()" />
                <div class="tiny muted">{{ 'pharm.remaining' | t }} {{ l.remaining }} {{ l.drug.unit }}</div>
              } @else { <span class="muted">—</span> }</td>
              <td class="small">
                @if (!subst[i]) { @for (p of l.proposal; track p.batchId) { <div class="mono">{{ p.batchNo }} <span class="muted">· {{ p.expiryDate | d }} · ×{{ p.take }}</span></div>
                  @if (p.warning) { <div class="tiny flag">{{ p.warning }}</div> } } }
                @else { <span class="muted">{{ 'pharm.substitute' | t }}</span> }
              </td>
              <td class="num nowrap">{{ (qty[i] ?? 0) * l.drug.unitPrice | ar }}</td>
            </tr>
          }
        </tbody>
        <tfoot><tr><td colspan="6" class="num"><b>{{ 'common.total' | t }}</b></td><td class="num nowrap"><b>{{ total() | ar }}</b></td></tr></tfoot>
      </table>
    </div>

    @if (rx.canDispense && !rx.expired && auth.can('pharmacy:dispense')) {
      <div class="card actions">
        <div class="small muted grow"><i class="pi pi-info-circle"></i> {{ 'pharm.payFirst' | t }}</div>
        <p-button [label]="'pharm.prepare' | t" icon="pi pi-shopping-bag" [loading]="busy()" [disabled]="total() <= 0" (onClick)="prepare()" />
      </div>
    }
  </div>

  <p-dialog [(visible)]="overrideOpen" [modal]="true" [header]="'rx.alerts' | t" [style]="{ width: 'min(560px, 96vw)' }">
    <p class="muted">{{ 'pharm.overrideHelp' | t }}</p>
    @for (a of alerts(); track $index) { <div class="alert-strip" [class.danger]="a.level === 'blocking'" style="margin-bottom: 8px"><i class="pi pi-exclamation-triangle"></i>{{ a.message }}</div> }
    <div class="field"><label for="f-ov">{{ 'pharm.override' | t }}</label><textarea id="f-ov" pTextarea [(ngModel)]="overrideReason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="overrideOpen.set(false)" />
      <p-button [label]="'pharm.prepare' | t" severity="danger" [disabled]="overrideReason.trim().length < 10" (onClick)="prepare(true)" /></ng-template>
  </p-dialog>
  } @else { <div class="page"><p-skeleton height="110px" styleClass="mb-3" /><p-skeleton height="300px" /></div> }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1; min-width: 260px; } .head h1 { font-size: 1.4rem; }
    .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .alert-strip { margin-bottom: 12px; flex-wrap: wrap; align-items: center; }
    .lines { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    .lines th { text-align: left; font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-soft); padding: 10px 12px; border-bottom: 1px solid var(--line); background: #fafbfc; }
    .lines td { padding: 12px; border-bottom: 1px solid var(--line); vertical-align: top; }
    .lines tfoot td { border-bottom: 0; background: #fafbfc; }
    .lines tr.done td { opacity: .55; }
    .lines tr.short td:first-child { box-shadow: inset 4px 0 0 var(--warn); }
    .num { text-align: right; } .nowrap { white-space: nowrap; }
    .tiny { font-size: 11.5px; margin-top: 3px; } .dci { margin-left: 6px; }
    .subst { display: flex; gap: 8px; align-items: center; margin-top: 6px; flex-wrap: wrap; }
    :host ::ng-deep .qty { width: 64px; text-align: center; }
    .card { overflow-x: auto; }
    .actions { display: flex; gap: 14px; align-items: center; margin-top: 14px; flex-wrap: wrap; }
  `],
})
export class DispensePage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly current = inject(CurrentPatient);
  readonly sev = sev;
  readonly Math = Math;

  readonly rx = signal<Rx | null>(null);
  readonly busy = signal(false);
  qty: number[] = [];
  subst: (string | null)[] = [];
  readonly total = signal(0);
  readonly alerts = signal<Alert[]>([]);
  readonly overrideOpen = signal(false);
  overrideReason = '';

  constructor() { effect(() => { const id = this.id(); untracked(() => void this.load(id)); }); }

  async load(id = this.id()) {
    const rx = await this.api.get<Rx>(`/pharmacy/prescriptions/${id}`);
    if (rx.preparedDispensation) { await this.router.navigate(['/pharmacy/dispensations', rx.preparedDispensation.id], { replaceUrl: true }); return; }
    this.rx.set(rx);
    this.qty = rx.lines.map((l) => Math.max(0, Math.min(l.remaining, l.inStock)));
    this.subst = rx.lines.map(() => null);
    this.current.set({ id: rx.patient.id, name: rx.patient.name, patientNo: rx.patient.patientNo });
    this.recalc();
  }

  substOpts(l: Line) { return l.substitutes.map((s) => ({ value: s.id, label: `${s.name} (${s.inStock})` })); }
  stockOf(l: Line, i: number) { const s = this.subst[i]; return s ? l.substitutes.find((x) => x.id === s)?.inStock ?? 0 : l.inStock; }
  recalc() {
    const rx = this.rx(); if (!rx) return;
    setTimeout(() => this.total.set(rx.lines.reduce((a, l, i) => a + (this.qty[i] ?? 0) * l.drug.unitPrice, 0)));
  }

  async prepare(withOverride = false) {
    const rx = this.rx(); if (!rx) return;
    const lines = rx.lines.flatMap((l, i) => (this.qty[i] ?? 0) > 0 && l.remaining > 0
      ? [{ prescriptionLineId: l.prescriptionLineId, quantity: this.qty[i], drugId: this.subst[i] ?? undefined }] : []);
    this.busy.set(true);
    try {
      const d = await this.api.post<{ id: string; alerts?: Alert[] }>('/pharmacy/dispensations', {
        prescriptionId: rx.id, lines, overrideReason: withOverride ? this.overrideReason.trim() : undefined,
      }, { silent: true });
      this.notify.ok(this.i18n.t('pharm.preparedOk'));
      for (const a of d.alerts ?? []) if (a.level !== 'info') this.notify.warn(a.message);
      await this.router.navigate(['/pharmacy/dispensations', d.id]);
    } catch (e) {
      const err = e as { status?: number; error?: { code?: string; dispensationId?: string; alerts?: Alert[]; message?: string | string[] } };
      if (err.error?.dispensationId) { await this.router.navigate(['/pharmacy/dispensations', err.error.dispensationId]); return; }
      if (err.status === 422 && err.error?.alerts) { this.alerts.set(err.error.alerts); this.overrideOpen.set(true); return; }
      const m = err.error?.message; this.notify.error(this.i18n.t('common.error'), Array.isArray(m) ? m.join(' · ') : m);
    } finally { this.busy.set(false); }
  }
}
