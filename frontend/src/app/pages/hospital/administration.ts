import { Component, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Button } from 'primeng/button';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { Textarea } from 'primeng/textarea';
import { Api } from '../../core/api';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';

export interface Adm {
  id: string; scheduledAt: string; time: string; status: string; drug: { code: string; name: string }; dose: string; route: string; instructions: string | null;
  prescriptionNo: string; late: boolean; canGiveNow: boolean; administeredAt: string | null; administeredBy: string | null; doseGiven: string | null;
  batchNo: string | null; patientChecked: boolean | null; drugChecked: boolean | null; notes: string | null;
}

/** Fenêtres « Donner » / « Non donné » d'une administration, partagées par la tournée et le séjour. */
@Component({
  selector: 'app-administration-dialogs',
  imports: [FormsModule, Button, Dialog, InputText, Select, Textarea, TPipe],
  template: `
  <p-dialog [visible]="!!give()" (visibleChange)="!$event && give.set(null)" [modal]="true" [header]="('hosp.give' | t) + ' · ' + (give()?.drug?.name ?? '')" [style]="{ width: 'min(480px, 96vw)' }">
    <div class="stack">
      <div class="small muted">{{ give()?.time }} · {{ give()?.dose }} · {{ give()?.prescriptionNo }}@if (give()?.instructions) { · {{ give()?.instructions }} }</div>
      <div class="field"><label>{{ 'hosp.doseGiven' | t }}</label><input pInputText [(ngModel)]="dose" /></div>
      <div class="field"><label><i class="pi pi-qrcode"></i> {{ 'hosp.scanPatient' | t }}</label><input pInputText class="mono" [(ngModel)]="patientBarcode" autocomplete="off" /></div>
      <div class="field"><label><i class="pi pi-qrcode"></i> {{ 'hosp.scanDrug' | t }}</label><input pInputText class="mono" [(ngModel)]="drugBarcode" autocomplete="off" /></div>
      <div class="field"><label>{{ 'common.notes' | t }}</label><input pInputText [(ngModel)]="notes" /></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="give.set(null)" />
      <p-button [label]="'hosp.give' | t" icon="pi pi-check" [loading]="busy()" (onClick)="doGive()" /></ng-template>
  </p-dialog>
  <p-dialog [visible]="!!notGiven()" (visibleChange)="!$event && notGiven.set(null)" [modal]="true" [header]="('hosp.notGiven' | t) + ' · ' + (notGiven()?.drug?.name ?? '')" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="stack">
      <p-select [options]="ngOpts()" [(ngModel)]="ngStatus" optionLabel="label" optionValue="value" appendTo="body" />
      <div class="field"><label>{{ 'hosp.notGivenReason' | t }}</label><textarea pTextarea [(ngModel)]="reason" rows="2"></textarea></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="notGiven.set(null)" />
      <p-button [label]="'common.confirm' | t" severity="danger" [disabled]="reason.trim().length < 3" (onClick)="doNotGiven()" /></ng-template>
  </p-dialog>`,
})
export class AdministrationDialogs {
  readonly changed = output<void>();
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly give = signal<Adm | null>(null);
  readonly notGiven = signal<Adm | null>(null);
  readonly busy = signal(false);
  dose = ''; patientBarcode = ''; drugBarcode = ''; notes = '';
  ngStatus = 'refused'; reason = '';
  readonly ngOpts = computed(() => { this.i18n.lang(); return ['refused', 'missed', 'held', 'not_available'].map((v) => ({ value: v, label: this.i18n.t(`hosp.statusAdm.${v}`) })); });

  openGive(a: Adm) { this.dose = a.dose; this.patientBarcode = ''; this.drugBarcode = ''; this.notes = ''; this.give.set(a); }
  openNotGiven(a: Adm) { this.ngStatus = 'refused'; this.reason = ''; this.notGiven.set(a); }
  async doGive() {
    const a = this.give(); if (!a) return;
    this.busy.set(true);
    try {
      await this.api.post(`/nursing/administrations/${a.id}/give`, {
        doseGiven: this.dose.trim() || undefined, patientBarcode: this.patientBarcode.trim() || undefined, drugBarcode: this.drugBarcode.trim() || undefined, notes: this.notes.trim() || undefined,
      });
      this.notify.ok(this.i18n.t('hosp.given')); this.give.set(null); this.changed.emit();
    } finally { this.busy.set(false); }
  }
  async doNotGiven() {
    const a = this.notGiven(); if (!a) return;
    await this.api.post(`/nursing/administrations/${a.id}/not-given`, { status: this.ngStatus, reason: this.reason.trim() });
    this.notGiven.set(null); this.changed.emit();
  }
}
