import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Button } from 'primeng/button';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { Checkbox } from 'primeng/checkbox';
import { Textarea } from 'primeng/textarea';
import { AutoComplete, type AutoCompleteCompleteEvent } from 'primeng/autocomplete';
import { Api } from '../core/api';
import { I18n, TPipe } from '../core/i18n.service';
import { Notify } from '../core/notify.service';
import { ROUTES, type Drug, type RxAlert } from '../pages/consultations/models';

interface L { drug: Drug; dose: string; route: string; frequency: string; timesPerDay: number | null; durationDays: number | null; quantity: number; instructions: string; isPrn: boolean }

/** Saisie d'une prescription avec contrôle des allergies et interactions ; envoie vers « url ». */
@Component({
  selector: 'app-rx-builder',
  imports: [FormsModule, Button, Dialog, InputText, InputNumber, Select, Checkbox, Textarea, AutoComplete, TPipe],
  template: `
    <p-autocomplete [(ngModel)]="pick" [suggestions]="hits()" (completeMethod)="search($event)" (onSelect)="add($event.value)" optionLabel="name" [minLength]="2" [delay]="250"
                    [placeholder]="'rx.drugSearch' | t" class="w-full" inputStyleClass="w-full" appendTo="body">
      <ng-template #item let-d><b>{{ d.name }}</b> <span class="muted small">{{ d.dci }} · {{ d.form }}</span></ng-template>
    </p-autocomplete>
    @for (l of lines(); track l.drug.id; let i = $index) {
      <div class="ln" [class.blocked]="alertsOf(l).some(a => a.level === 'blocking')">
        <div class="top"><b>{{ l.drug.name }}</b><span class="grow"></span><p-button icon="pi pi-times" [text]="true" severity="secondary" (onClick)="remove(i)" /></div>
        <div class="g">
          <div class="field"><label>{{ 'rx.dose' | t }}</label><input pInputText [(ngModel)]="l.dose" (ngModelChange)="freq(l)" /></div>
          <div class="field"><label>{{ 'rx.route' | t }}</label><p-select [options]="routeOpts()" [(ngModel)]="l.route" optionLabel="label" optionValue="value" appendTo="body" /></div>
          <div class="field"><label>{{ 'rx.timesPerDay' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="l.timesPerDay" [min]="1" [max]="24" (ngModelChange)="freq(l)" /></div>
          <div class="field"><label>{{ 'rx.duration' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="l.durationDays" [min]="1" [max]="365" (ngModelChange)="freq(l)" /></div>
          <div class="field"><label>{{ 'rx.quantity' | t }}</label><p-inputnumber locale="fr-FR" [(ngModel)]="l.quantity" [min]="1" /></div>
          <div class="field w2"><label>{{ 'rx.frequency' | t }}</label><input pInputText [(ngModel)]="l.frequency" /></div>
          <div class="field w2"><label>{{ 'rx.instructions' | t }}</label><input pInputText [(ngModel)]="l.instructions" /></div>
          <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="l.isPrn" /> {{ 'rx.prn' | t }}</label>
        </div>
        @for (a of alertsOf(l); track $index) { <div class="al {{ a.level }}"><i class="pi pi-exclamation-triangle"></i> <b>{{ 'rx.level.' + a.level | t }}</b> · {{ a.message }}</div> }
      </div>
    }
    @if (lines().length) { <div class="row end"><p-button [label]="'rx.issue' | t" icon="pi pi-check" [loading]="busy()" (onClick)="submit()" /></div> }

    <p-dialog [(visible)]="ovOpen" [modal]="true" [header]="'rx.alerts' | t" [style]="{ width: 'min(560px, 96vw)' }">
      <p class="muted">{{ 'rx.overrideHelp' | t }}</p>
      @for (a of alerts(); track $index) { <div class="al {{ a.level }}">{{ a.message }}</div> }
      <div class="field" style="margin-top: 12px"><label>{{ 'rx.override' | t }}</label><textarea pTextarea [(ngModel)]="ov" rows="3"></textarea></div>
      <ng-template #footer><p-button [label]="'common.edit' | t" [text]="true" severity="secondary" (onClick)="ovOpen.set(false)" />
        <p-button [label]="'rx.prescribeAnyway' | t" severity="danger" [disabled]="ov.trim().length < 10" (onClick)="submit(true)" /></ng-template>
    </p-dialog>`,
  styles: [`
    .ln { margin-top: 12px; border: 1px solid var(--line); border-radius: 12px; padding: 10px 12px; }
    .ln.blocked { border-color: #fecaca; box-shadow: inset 4px 0 0 var(--alert); }
    .top { display: flex; align-items: center; gap: 8px; }
    .g { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 8px 10px; align-items: end; }
    .g .w2 { grid-column: span 2; }
    @media (max-width: 800px) { .g { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    :host ::ng-deep .g .p-inputnumber-input, .g input { width: 100%; min-width: 0; }
    .al { margin-top: 6px; padding: 6px 10px; border-radius: 8px; font-size: 13px; background: #eef2f9; }
    .al.blocking { background: #fef2f2; color: #991b1b; } .al.warning { background: #fff7ed; color: #9a3412; }
  `],
})
export class RxBuilder {
  readonly url = input.required<string>();
  readonly patientId = input.required<string>();
  readonly done = output<void>();
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  pick: Drug | null = null;
  readonly hits = signal<Drug[]>([]);
  readonly lines = signal<L[]>([]);
  readonly alerts = signal<RxAlert[]>([]);
  readonly busy = signal(false);
  readonly ovOpen = signal(false);
  ov = '';
  readonly routeOpts = computed(() => { this.i18n.lang(); return ROUTES.map((v) => ({ value: v, label: this.i18n.t(`rx.routes.${v}`) })); });

  async search(e: AutoCompleteCompleteEvent) { this.hits.set(await this.api.get<Drug[]>('/drugs', { q: e.query }, { silent: true }).catch(() => [])); }
  add(d: Drug) {
    if (!this.lines().some((l) => l.drug.id === d.id)) {
      const l: L = { drug: d, dose: `1 ${d.unit}`, route: d.defaultRoute || 'oral', frequency: '', timesPerDay: 2, durationDays: 5, quantity: 10, instructions: '', isPrn: false };
      this.freq(l); this.lines.update((x) => [...x, l]); void this.check();
    }
    setTimeout(() => (this.pick = null));
  }
  freq(l: L) {
    l.frequency = l.timesPerDay ? `${l.dose} × ${l.timesPerDay} / j` : l.dose;
    l.quantity = Math.max(1, Math.ceil((Number.parseFloat(l.dose.replace(',', '.')) || 1) * (l.timesPerDay ?? 1) * (l.durationDays ?? 1)));
  }
  remove(i: number) { this.lines.update((x) => x.filter((_, k) => k !== i)); void this.check(); }
  alertsOf(l: L) { return this.alerts().filter((a) => a.drugIds.includes(l.drug.id)); }
  async check() {
    const ids = this.lines().map((l) => l.drug.id);
    if (!ids.length) { this.alerts.set([]); return; }
    const r = await this.api.post<{ alerts: RxAlert[] }>('/prescriptions/check', { patientId: this.patientId(), drugIds: ids }, { silent: true }).catch(() => null);
    if (r) this.alerts.set(r.alerts);
  }
  async submit(withOverride = false) {
    this.busy.set(true);
    try {
      await this.api.post(this.url(), {
        lines: this.lines().map((l) => ({ drugId: l.drug.id, dose: l.dose.trim(), route: l.route, frequency: l.frequency.trim() || l.dose, timesPerDay: l.timesPerDay ?? undefined,
          durationDays: l.durationDays ?? undefined, quantity: l.quantity, instructions: l.instructions.trim() || undefined, isPrn: l.isPrn })),
        overrideReason: withOverride ? this.ov.trim() : undefined,
      }, { silent: true });
      this.notify.ok(this.i18n.t('rx.issued')); this.lines.set([]); this.alerts.set([]); this.ovOpen.set(false); this.ov = '';
      this.done.emit();
    } catch (e) {
      const err = e as { status?: number; error?: { code?: string; alerts?: RxAlert[]; message?: string | string[] } };
      if (err.status === 422 && err.error?.alerts) { this.alerts.set(err.error.alerts); this.ovOpen.set(true); }
      else { const m = err.error?.message; this.notify.error(this.i18n.t('common.error'), Array.isArray(m) ? m.join(' · ') : m); }
    } finally { this.busy.set(false); }
  }
}
