import { Component, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { Checkbox } from 'primeng/checkbox';
import { SelectButton } from 'primeng/selectbutton';
import { Message } from 'primeng/message';
import { Api, apiMessage } from '../../core/api';
import { I18n, TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES } from '../../core/format';
import { type Contact, type Patient, fromIso, isoDay } from './models';

interface Dup { id: string; patientNo: string; lastName: string; firstName: string; dob: string; phone: string | null; score?: number; reasons?: string[] }

/** Formulaire patient : création (avec alerte de ressemblance) ou modification. */
@Component({
  selector: 'app-patient-form',
  imports: [FormsModule, RouterLink, Button, InputText, Select, DatePicker, Checkbox, SelectButton, Message, TPipe, ...FORMAT_PIPES],
  template: `
  <form class="stack" (ngSubmit)="save()" #f="ngForm">
    @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
    <div class="section-label">{{ 'patient.identity' | t }}</div>
    <div class="form-grid">
      <div class="field"><label>{{ 'patient.lastName' | t }} <span class="req">*</span></label>
        <input pInputText name="ln" [(ngModel)]="m.lastName" required (blur)="m.lastName = (m.lastName || '').toUpperCase(); checkDup()" /></div>
      <div class="field"><label>{{ 'patient.firstName' | t }} <span class="req">*</span></label>
        <input pInputText name="fn" [(ngModel)]="m.firstName" required (blur)="checkDup()" /></div>
      <div class="field"><label>{{ 'patient.dob' | t }} <span class="req">*</span></label>
        <p-datepicker name="dob" [(ngModel)]="dob" dateFormat="dd/mm/yy" [maxDate]="today" [showIcon]="true" (onSelect)="checkDup()" (onBlur)="checkDup()" appendTo="body" />
        <label class="check small"><p-checkbox name="est" [(ngModel)]="m.dobIsEstimated" [binary]="true" />{{ 'patient.dobEstimated' | t }}</label></div>
      <div class="field"><label>{{ 'patient.sex' | t }} <span class="req">*</span></label>
        <p-selectbutton name="sex" [options]="sexes()" [(ngModel)]="m.sex" optionLabel="label" optionValue="value" [allowEmpty]="false" /></div>
      <div class="field"><label>{{ 'patient.nationalId' | t }}</label><input pInputText name="cin" [(ngModel)]="m.nationalId" inputmode="numeric" maxlength="12" (blur)="checkDup()" /></div>
      <div class="field"><label>{{ 'patient.maritalStatus' | t }}</label>
        <p-select name="ms" [options]="maritals()" [(ngModel)]="m.maritalStatus" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'common.select' | t" appendTo="body" /></div>
      <div class="field"><label>{{ 'patient.occupation' | t }}</label><input pInputText name="occ" [(ngModel)]="m.occupation" /></div>
      <div class="field"><label>{{ 'patient.preferredLanguage' | t }}</label>
        <p-selectbutton name="lang" [options]="langs" [(ngModel)]="m.preferredLanguage" optionLabel="label" optionValue="value" [allowEmpty]="false" /></div>
    </div>

    <div class="section-label">{{ 'patient.contact' | t }}</div>
    <div class="form-grid">
      <div class="field"><label>{{ 'patient.phone' | t }}</label><input pInputText name="ph" [(ngModel)]="m.phone" placeholder="034 00 000 00" inputmode="tel" (blur)="checkDup()" /></div>
      <div class="field"><label>{{ 'patient.phoneAlt' | t }}</label><input pInputText name="ph2" [(ngModel)]="m.phoneAlt" inputmode="tel" /></div>
      <div class="field"><label>{{ 'patient.email' | t }}</label><input pInputText name="em" [(ngModel)]="m.email" type="email" /></div>
      <div class="field"><label>{{ 'patient.address' | t }}</label><input pInputText name="ad" [(ngModel)]="m.address" placeholder="Lot …" /></div>
      <div class="field"><label>{{ 'patient.fokontany' | t }}</label><input pInputText name="fk" [(ngModel)]="m.fokontany" /></div>
      <div class="field"><label>{{ 'patient.city' | t }}</label><input pInputText name="ci" [(ngModel)]="m.city" /></div>
    </div>

    @if (!patient()) {
      <div class="section-label">{{ 'patient.contacts' | t }}</div>
      @for (c of contacts; track $index) {
        <div class="form-grid contact">
          <div class="field"><label>{{ 'patient.lastName' | t }}</label><input pInputText [name]="'cn' + $index" [(ngModel)]="c.fullName" /></div>
          <div class="field"><label>{{ 'patient.relationship' | t }}</label><input pInputText [name]="'cr' + $index" [(ngModel)]="c.relationship" placeholder="Mère, époux…" /></div>
          <div class="field"><label>{{ 'patient.phone' | t }}</label><input pInputText [name]="'cp' + $index" [(ngModel)]="c.phone" inputmode="tel" /></div>
          <div class="field" style="justify-content: flex-end"><div class="row">
            <label class="check small"><p-checkbox [name]="'cg' + $index" [(ngModel)]="c.isLegalGuardian" [binary]="true" />{{ 'patient.guardian' | t }}</label>
            <span class="spacer"></span><p-button icon="pi pi-trash" [text]="true" severity="danger" (onClick)="contacts.splice($index, 1)" /></div></div>
        </div>
      }
      <div><p-button [label]="'common.add' | t" icon="pi pi-plus" [text]="true" (onClick)="contacts.push({ fullName: '', relationship: '', phone: '', isLegalGuardian: false })" /></div>

      <div class="section-label">{{ 'patient.consents' | t }}</div>
      <label class="check"><p-checkbox name="cd" [(ngModel)]="consentData" [binary]="true" />{{ 'patient.consentData' | t }} <span class="req" style="color: var(--danger)">*</span></label>
      <label class="check"><p-checkbox name="cs" [(ngModel)]="consentSms" [binary]="true" />{{ 'patient.consentSms' | t }}</label>
    }

    @if (dups().length) {
      <div class="alert-strip">
        <i class="pi pi-exclamation-triangle"></i>
        <div class="stack" style="gap: 6px; flex: 1">
          <b>{{ 'patient.duplicatesTitle' | t }}</b><span class="small">{{ 'patient.duplicatesHelp' | t }}</span>
          @for (d of dups(); track d.id) {
            <div class="row small"><span class="mono">{{ d.patientNo }}</span><b>{{ d.lastName }} {{ d.firstName }}</b><span>{{ d.dob | d }}</span><span class="mono">{{ d.phone | phone }}</span>
              <a [routerLink]="['/patients', d.id]" target="_blank">{{ 'patient.useThis' | t }} ↗</a></div>
          }
        </div>
      </div>
    }

    <div class="row" style="justify-content: flex-end">
      <ng-content />
      <p-button type="submit" [label]="(dups().length && !patient() ? 'patient.createAnyway' : 'common.save') | t" icon="pi pi-check" [loading]="busy()" [disabled]="!valid()" />
    </div>
  </form>`,
  styles: [`.contact { grid-template-columns: 1.3fr 1fr 1fr 1fr; padding: 10px; border: 1px dashed var(--line); border-radius: 12px; } @media (max-width: 900px) { .contact { grid-template-columns: 1fr 1fr; } }`],
})
export class PatientForm {
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  readonly patient = input<Patient | null>(null);
  readonly saved = output<{ id: string; possibleDuplicates?: unknown[] }>();
  readonly busy = signal(false);
  readonly error = signal('');
  readonly dups = signal<Dup[]>([]);
  readonly today = new Date();
  readonly langs = [{ label: 'Français', value: 'fr' }, { label: 'Malagasy', value: 'mg' }];
  readonly sexes = computed(() => { this.i18n.lang(); return [{ label: this.i18n.t('common.male'), value: 'M' }, { label: this.i18n.t('common.female'), value: 'F' }, { label: this.i18n.t('common.other'), value: 'O' }]; });
  readonly maritals = computed(() => { this.i18n.lang(); return ['single', 'married', 'cohabiting', 'divorced', 'widowed', 'unknown'].map((v) => ({ value: v, label: this.i18n.t('marital.' + v) })); });
  m: Partial<Patient> = { sex: 'F', preferredLanguage: 'mg', dobIsEstimated: false, city: 'Antananarivo' };
  dob: Date | null = null;
  contacts: Contact[] = [];
  consentData = true;
  consentSms = true;
  private lastCheck = '';

  ngOnInit() {
    const p = this.patient();
    if (p) { this.m = { ...p }; this.dob = fromIso(p.dob); }
  }

  valid() { return !!this.m.lastName?.trim() && !!this.m.firstName?.trim() && !!this.dob && !!this.m.sex && (this.patient() || this.consentData); }

  async checkDup() {
    if (this.patient() || !this.m.lastName?.trim() || !this.m.firstName?.trim()) return;
    const body = { lastName: this.m.lastName.trim(), firstName: this.m.firstName.trim(), dob: isoDay(this.dob), phone: this.m.phone || undefined, nationalId: this.m.nationalId || undefined };
    const key = JSON.stringify(body);
    if (key === this.lastCheck) return;
    this.lastCheck = key;
    try {
      const r = await this.api.post<Dup[] | { candidates?: Dup[]; data?: Dup[] }>('/patients/duplicates', body, { silent: true });
      this.dups.set(Array.isArray(r) ? r : r.candidates ?? r.data ?? []);
    } catch { /* l'alerte est une aide, pas un blocage */ }
  }

  async save() {
    if (!this.valid()) return;
    this.busy.set(true); this.error.set('');
    const clean = (s?: string | null) => (s && s.trim() ? s.trim() : undefined);
    const body: Record<string, unknown> = {
      lastName: this.m.lastName!.trim().toUpperCase(), firstName: this.m.firstName!.trim(), dob: isoDay(this.dob), dobIsEstimated: !!this.m.dobIsEstimated, sex: this.m.sex,
      nationalId: clean(this.m.nationalId), phone: clean(this.m.phone), phoneAlt: clean(this.m.phoneAlt), email: clean(this.m.email), address: clean(this.m.address),
      fokontany: clean(this.m.fokontany), city: clean(this.m.city), occupation: clean(this.m.occupation), maritalStatus: this.m.maritalStatus || undefined,
      preferredLanguage: this.m.preferredLanguage,
    };
    try {
      if (this.patient()) {
        await this.api.patch(`/patients/${this.patient()!.id}`, body, { silent: true });
        this.saved.emit({ id: this.patient()!.id });
      } else {
        body['contacts'] = this.contacts.filter((c) => c.fullName.trim() && c.phone.trim());
        body['consentDataProcessing'] = this.consentData; body['consentSms'] = this.consentSms;
        const r = await this.api.post<{ id?: string; patient?: { id: string }; possibleDuplicates?: unknown[] }>('/patients', body, { silent: true });
        this.saved.emit({ id: r.id ?? r.patient!.id, possibleDuplicates: r.possibleDuplicates });
      }
    } catch (e) { this.error.set(apiMessage(e)); }
    finally { this.busy.set(false); }
  }
}
