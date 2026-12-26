import { Component, computed, inject, input, model, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Dialog } from 'primeng/dialog';
import { Button } from 'primeng/button';
import { Select } from 'primeng/select';
import { AutoComplete, type AutoCompleteCompleteEvent } from 'primeng/autocomplete';
import { InputText } from 'primeng/inputtext';
import { Checkbox } from 'primeng/checkbox';
import { Message } from 'primeng/message';
import { Api, apiMessage, type Page } from '../../core/api';
import { I18n, TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES, todayMg } from '../../core/format';

export interface Practitioner { id: string; name: string; specialty: { code: string; name: string } | null; department: string | null; workingDays: string[] }
interface Day { date: string; slots: { start: string; end?: string }[] }
interface PatientHit { id: string; patientNo: string; lastName: string; firstName: string; age: number; phone: string | null }

/** Prise de rendez-vous : praticien → créneau libre → patient. Sert aussi au report. */
@Component({
  selector: 'app-booking-dialog',
  imports: [FormsModule, Dialog, Button, Select, AutoComplete, InputText, Checkbox, Message, TPipe, ...FORMAT_PIPES],
  template: `
  <p-dialog [(visible)]="visible" [modal]="true" [header]="(rescheduleId() ? 'appt.reschedule' : 'appt.new') | t" [style]="{ width: 'min(860px, 96vw)' }" [draggable]="false" (onShow)="init()">
    <div class="stack">
      @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
      <div class="form-grid">
        <div class="field"><label>{{ 'appt.practitioner' | t }}</label>
          <p-select [options]="practitioners()" [(ngModel)]="staffId" (onChange)="loadSlots()" optionLabel="name" optionValue="id" [filter]="true" filterBy="name" [placeholder]="'common.select' | t" appendTo="body">
            <ng-template #item let-p><div><b>{{ p.name }}</b><div class="small muted">{{ p.specialty?.name }} · {{ p.workingDays.join(', ') }}</div></div></ng-template>
          </p-select></div>
        @if (!rescheduleId()) {
          <div class="field"><label>{{ 'appt.choosePatient' | t }}</label>
            <p-autocomplete [(ngModel)]="patient" [suggestions]="hits()" (completeMethod)="findPatient($event)" optionLabel="label" [placeholder]="'appt.searchPatient' | t" [forceSelection]="true" appendTo="body" [delay]="250">
              <ng-template #item let-h><div><b>{{ h.lastName }}</b> {{ h.firstName }} <span class="muted small mono">· {{ h.patientNo }} · {{ h.age }} {{ 'common.years' | t }}</span></div></ng-template>
            </p-autocomplete></div>
        }
      </div>

      @if (staffId) {
        <div class="section-label">{{ 'appt.chooseSlot' | t }}</div>
        <div class="days">
          @for (d of days(); track d.date) {
            <div class="day">
              <div class="dh">{{ d.date | d }}</div>
              <div class="slots">@for (s of d.slots; track s.start) {
                <button type="button" class="slot" [class.on]="date === d.date && time === s.start" (click)="date = d.date; time = s.start">{{ s.start }}</button>
              }</div>
            </div>
          } @empty { <div class="muted">{{ loadingSlots() ? ('common.loading' | t) : ('appt.noSlot' | t) }}</div> }
        </div>
      }

      <div class="form-grid">
        <div class="field"><label>{{ 'common.reason' | t }}</label><input pInputText [(ngModel)]="reason" placeholder="Consultation, suivi, contrôle…" /></div>
        @if (!rescheduleId()) {
          <div class="field"><label>{{ 'appt.channel' | t }}</label><p-select [options]="channels()" [(ngModel)]="channel" optionLabel="label" optionValue="value" appendTo="body" /></div>
          <label class="check"><p-checkbox [(ngModel)]="urgent" [binary]="true" />{{ 'appt.urgent' | t }}</label>
          <label class="check"><p-checkbox [(ngModel)]="sendSms" [binary]="true" />{{ 'appt.sendSms' | t }}</label>
        }
      </div>
    </div>
    <ng-template #footer>
      <span class="muted small" style="margin-right: auto">@if (date && time) { {{ date | d }} · {{ time }} }</span>
      <p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="visible.set(false)" />
      <p-button [label]="'common.save' | t" icon="pi pi-check" [loading]="busy()" [disabled]="!staffId || !date || !time || (!rescheduleId() && !patient)" (onClick)="save()" />
    </ng-template>
  </p-dialog>`,
  styles: [`
    .days { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); gap: 12px; max-height: 300px; overflow: auto; }
    .day { border: 1px solid var(--line); border-radius: 12px; padding: 10px; }
    .dh { font-weight: 700; margin-bottom: 8px; color: var(--brand-ink); }
    .slots { display: flex; flex-wrap: wrap; gap: 6px; }
    .slot { border: 1px solid var(--line); background: white; border-radius: 8px; padding: 4px 9px; font: inherit; font-size: 12.5px; font-variant-numeric: tabular-nums; cursor: pointer; }
    .slot:hover { border-color: var(--brand); }
    .slot.on { background: var(--brand); color: white; border-color: var(--brand); }
  `],
})
export class BookingDialog {
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  readonly visible = model(false);
  readonly practitioners = input<Practitioner[]>([]);
  readonly presetPatientId = input<string | null>(null);
  readonly rescheduleId = input<string | null>(null);
  readonly presetStaffId = input<string | null>(null);
  readonly saved = output<void>();
  readonly days = signal<Day[]>([]);
  readonly hits = signal<(PatientHit & { label: string })[]>([]);
  readonly busy = signal(false);
  readonly loadingSlots = signal(false);
  readonly error = signal('');
  readonly channels = computed(() => { this.i18n.lang(); return ['phone', 'walk_in', 'sms', 'whatsapp', 'web', 'email'].map((v) => ({ value: v, label: this.i18n.t('appt.channels.' + v) })); });
  staffId: string | null = null;
  patient: (PatientHit & { label: string }) | null = null;
  date = ''; time = ''; reason = ''; channel = 'phone'; urgent = false; sendSms = true;

  async init() {
    this.error.set(''); this.date = ''; this.time = ''; this.days.set([]);
    this.staffId = this.presetStaffId() ?? this.staffId;
    if (this.presetPatientId()) {
      const p = await this.api.get<PatientHit>(`/patients/${this.presetPatientId()}`);
      this.patient = { ...p, label: `${p.lastName} ${p.firstName} · ${p.patientNo}` };
    }
    if (this.staffId) void this.loadSlots();
  }

  async loadSlots() {
    if (!this.staffId) return;
    this.loadingSlots.set(true); this.date = ''; this.time = '';
    try {
      const r = await this.api.get<{ days: Day[] }>(`/practitioners/${this.staffId}/availability`, { from: todayMg(), days: 14 });
      this.days.set(r.days.filter((d) => d.slots.length));
    } finally { this.loadingSlots.set(false); }
  }

  async findPatient(e: AutoCompleteCompleteEvent) {
    const r = await this.api.get<Page<PatientHit>>('/patients', { q: e.query, pageSize: 8 }, { silent: true });
    this.hits.set(r.data.map((p) => ({ ...p, label: `${p.lastName} ${p.firstName} · ${p.patientNo}` })));
  }

  async save() {
    this.busy.set(true); this.error.set('');
    try {
      if (this.rescheduleId()) {
        await this.api.post(`/appointments/${this.rescheduleId()}/reschedule`, { date: this.date, time: this.time, staffId: this.staffId, reason: this.reason || undefined }, { silent: true });
      } else {
        await this.api.post('/appointments', { patientId: this.patient!.id, staffId: this.staffId, date: this.date, time: this.time, channel: this.channel, reason: this.reason || undefined, isUrgent: this.urgent, sendSms: this.sendSms }, { silent: true });
      }
      this.visible.set(false); this.reason = ''; this.patient = null;
      this.saved.emit();
    } catch (e) { this.error.set(apiMessage(e)); }
    finally { this.busy.set(false); }
  }
}
