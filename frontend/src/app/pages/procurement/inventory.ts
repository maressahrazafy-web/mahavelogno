import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ConfirmationService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Checkbox } from 'primeng/checkbox';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';

interface ILine {
  lineId: string; batchId: string; drugId: string; drug: string; code: string; unit: string; batchNo: string; expiryDate: string; expired: boolean; quarantined: boolean;
  expectedQty: number; countedQty: number | null; difference: number | null; unitCost: number; valueDifference: number | null; note: string | null; countedBy: string | null;
}
interface Inv {
  id: string; inventoryNo: string; status: string; notes: string | null; startedAt: string; startedBy: string; validatedAt: string | null; validatedBy: string | null;
  progress: { lines: number; counted: number; remaining: number; pct: number };
  discrepancies: { lines: number; gainValue: number; lossValue: number; netValue: number; absoluteValue: number; approvalThreshold: number; approvalRequired: boolean };
  lines: ILine[];
}

/** Inventaire physique : saisie des quantités comptées par lot, écarts valorisés, validation (corrige le stock). */
@Component({
  selector: 'app-inventory',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputText, InputNumber, Checkbox, Textarea, Skeleton, TPipe, ...FORMAT_PIPES],
  template: `
  @if (v(); as v) {
  <div class="page">
    <a routerLink="/procurement" class="back"><i class="pi pi-arrow-left"></i> {{ 'proc.inventories' | t }}</a>
    <div class="card head">
      <span class="icon-bubble lg"><i class="pi pi-check-square"></i></span>
      <div class="id">
        <div class="row wrap"><h1 class="mono">{{ v.inventoryNo }}</h1><p-tag [severity]="sev(v.status)" [value]="'proc.status.' + v.status | t" /></div>
        <div class="meta"><span>{{ v.startedAt | d: true }} · {{ v.startedBy }}</span>@if (v.notes) { <span>{{ v.notes }}</span> }
          @if (v.validatedBy) { <span><i class="pi pi-verified"></i> {{ v.validatedBy }} · {{ v.validatedAt | d: true }}</span> }</div>
      </div>
      <div class="acts">
        <p-button [label]="'proc.sheet' | t" icon="pi pi-file-excel" severity="secondary" [outlined]="true" (onClick)="sheet()" />
        @if (open()) {
          <p-button [label]="'common.cancel' | t" severity="danger" [text]="true" (onClick)="cancelOpen.set(true)" />
          <p-button [label]="'proc.saveCounts' | t" icon="pi pi-save" severity="secondary" [disabled]="!dirty" [loading]="busy()" (onClick)="save()" />
          <p-button [label]="'proc.validateInv' | t" icon="pi pi-verified" (onClick)="validateOpen.set(true)" [disabled]="dirty" />
        }
      </div>
    </div>

    <div class="grid cols-4" style="margin-bottom: 14px">
      <div class="card kpi"><span class="label">{{ 'proc.counted' | t }}</span><span class="value">{{ v.progress.counted }} / {{ v.progress.lines }}</span>
        <div class="bar"><span [style.width.%]="v.progress.pct"></span></div></div>
      <div class="card kpi"><span class="label">{{ 'proc.gap' | t }}</span><span class="value">{{ v.discrepancies.lines }}</span></div>
      <div class="card kpi"><span class="label">{{ 'proc.gap' | t }} +</span><span class="value ok">{{ v.discrepancies.gainValue | ar }}</span></div>
      <div class="card kpi"><span class="label">{{ 'proc.gap' | t }} −</span><span class="value ko">{{ v.discrepancies.lossValue | ar }}</span></div>
    </div>

    <div class="card flush">
      <table class="lines">
        <thead><tr><th>{{ 'pharm.drugs' | t }}</th><th>{{ 'pharm.batch' | t }}</th><th>{{ 'pharm.expiry' | t }}</th><th class="num">{{ 'proc.expected' | t }}</th>
          <th class="num">{{ 'proc.countedQty' | t }}</th><th class="num">{{ 'proc.gap' | t }}</th><th>{{ 'common.notes' | t }}</th></tr></thead>
        <tbody>
          @for (l of v.lines; track l.lineId) {
            <tr [class.gap]="gap(l) !== 0 && gap(l) !== null">
              <td><b>{{ l.drug }}</b><span class="mono tiny muted code">{{ l.code }}</span></td>
              <td class="mono small">{{ l.batchNo }} @if (l.quarantined) { <span class="pill danger">Q</span> }</td>
              <td [class.flag]="l.expired">{{ l.expiryDate | d }}</td>
              <td class="num">{{ l.expectedQty }}</td>
              <td class="num">@if (open()) { <p-inputnumber locale="fr-FR" [(ngModel)]="counts[l.batchId]" [min]="0" inputStyleClass="n" (ngModelChange)="dirty = true" [placeholder]="'—'" /> }
                @else { {{ l.countedQty ?? '—' }} }</td>
              <td class="num" [class.flag]="(gap(l) ?? 0) < 0" [class.plus]="(gap(l) ?? 0) > 0">{{ gap(l) === null ? '' : (gap(l)! > 0 ? '+' : '') + gap(l) }}</td>
              <td>@if (open()) { <input pInputText class="note" [(ngModel)]="notes[l.batchId]" (ngModelChange)="dirty = true" /> } @else { <span class="small">{{ l.note }}</span> }</td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  </div>

  <p-dialog [(visible)]="validateOpen" [modal]="true" [header]="'proc.validateInv' | t" [style]="{ width: 'min(500px, 96vw)' }">
    <div class="stack">
      <div class="small">{{ 'proc.counted' | t }} : <b>{{ v.progress.counted }} / {{ v.progress.lines }}</b> · {{ 'proc.gap' | t }} : <b>{{ v.discrepancies.netValue | ar }}</b></div>
      @if (v.progress.remaining) { <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="uncounted" /> {{ 'proc.uncounted' | t }}</label> }
      <textarea pTextarea [(ngModel)]="comment" rows="2" [placeholder]="'pharm.override' | t"></textarea>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="validateOpen.set(false)" />
      <p-button [label]="'proc.validateInv' | t" icon="pi pi-verified" (onClick)="validate()" /></ng-template>
  </p-dialog>
  <p-dialog [(visible)]="cancelOpen" [modal]="true" [header]="'common.cancel' | t" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="field"><label for="f-ic">{{ 'common.reason' | t }}</label><textarea id="f-ic" pTextarea [(ngModel)]="reason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="cancelOpen.set(false)" />
      <p-button [label]="'common.confirm' | t" severity="danger" [disabled]="reason.trim().length < 3" (onClick)="doCancel()" /></ng-template>
  </p-dialog>
  } @else { <div class="page"><p-skeleton height="110px" styleClass="mb-3" /><p-skeleton height="300px" /></div> }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1 1 360px; min-width: 0; } .head h1 { font-size: 1.4rem; }
    .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .value.ok { color: var(--brand); } .value.ko { color: var(--danger); }
    .bar { height: 5px; background: var(--bg); border-radius: 4px; overflow: hidden; margin-top: 6px; }
    .bar span { display: block; height: 100%; background: var(--brand); }
    .lines { width: 100%; border-collapse: collapse; font-size: 13.5px; }
    .lines th { text-align: left; font-size: 11.5px; text-transform: uppercase; letter-spacing: .05em; color: var(--ink-soft); padding: 10px 12px; border-bottom: 1px solid var(--line); background: #fafbfc; }
    .lines td { padding: 8px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; }
    .lines tr.gap td { background: #fffbf3; }
    .num { text-align: right; } .tiny { font-size: 11.5px; } .plus { color: var(--brand); font-weight: 700; }
    :host ::ng-deep .n { width: 90px; text-align: right; }
    .note { width: 100%; min-width: 120px; } .code { margin-left: 6px; }
    .card.flush { overflow-x: auto; }
  `],
})
export class InventoryPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly sev = sev;

  readonly v = signal<Inv | null>(null);
  readonly busy = signal(false);
  readonly open = computed(() => this.v()?.status === 'in_progress' && this.auth.can('pharmacy:inventory'));
  counts: Record<string, number | null> = {};
  notes: Record<string, string> = {};
  dirty = false;
  readonly validateOpen = signal(false); uncounted = false; comment = '';
  readonly cancelOpen = signal(false); reason = '';

  constructor() { effect(() => { const id = this.id(); untracked(() => void this.load(id)); }); }
  async load(id = this.id()) {
    const v = await this.api.get<Inv>(`/procurement/inventories/${id}`);
    this.v.set(v);
    this.counts = Object.fromEntries(v.lines.map((l) => [l.batchId, l.countedQty]));
    this.notes = Object.fromEntries(v.lines.map((l) => [l.batchId, l.note ?? '']));
    this.dirty = false;
  }
  gap(l: ILine) { const c = this.counts[l.batchId]; return c === null || c === undefined ? null : c - l.expectedQty; }
  async save() {
    const v = this.v(); if (!v) return;
    const counts = v.lines.filter((l) => this.counts[l.batchId] !== null && this.counts[l.batchId] !== undefined)
      .map((l) => ({ batchId: l.batchId, countedQty: this.counts[l.batchId], note: this.notes[l.batchId]?.trim() || undefined }));
    this.busy.set(true);
    try { await this.api.put(`/procurement/inventories/${this.id()}/counts`, { counts }); this.notify.ok(this.i18n.t('proc.countsSaved')); await this.load(); }
    finally { this.busy.set(false); }
  }
  async validate() {
    await this.api.post(`/procurement/inventories/${this.id()}/validate`, { comment: this.comment.trim() || undefined, uncountedAsExpected: this.uncounted || undefined });
    this.validateOpen.set(false); this.notify.ok(this.i18n.t('proc.validatedInv')); await this.load();
  }
  async doCancel() {
    await this.api.post(`/procurement/inventories/${this.id()}/cancel`, { reason: this.reason.trim() });
    this.cancelOpen.set(false); await this.load();
  }
  async sheet() {
    const { blob, name } = await this.api.file(`/procurement/inventories/${this.id()}/sheet`, { blind: true });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name.endsWith('.xlsx') ? name : `${this.v()?.inventoryNo ?? 'inventaire'}.xlsx`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }
}
