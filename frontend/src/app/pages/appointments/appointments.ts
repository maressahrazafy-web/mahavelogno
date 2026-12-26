import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { Tag } from 'primeng/tag';
import { Menu } from 'primeng/menu';
import { Tabs, TabList, Tab } from 'primeng/tabs';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { ConfirmationService, type MenuItem } from 'primeng/api';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES, todayMg } from '../../core/format';
import { sev } from '../../shared/status';
import { isoDay, fromIso } from '../patients/models';
import { BookingDialog, type Practitioner } from './booking-dialog';

interface Appt {
  id: string; date: string; start: string; end: string; status: string; channel: string; reason: string | null; isUrgent: boolean; isOverbooked: boolean;
  patient: { id: string; patientNo: string; name: string; age: number; phone: string | null }; practitioner: { id: string; name: string; specialty: string | null };
  ticket: { id: string; ticketNo: string; status: string } | null; cancelReason: string | null;
}
interface Wait { id: string; status: string; reason: string | null; createdAt: string; patient: { id: string; name: string; patientNo: string; phone: string | null }; practitioner: string | null; specialty: string | null; preferredFrom: string | null; preferredTo: string | null }

@Component({
  selector: 'app-appointments',
  imports: [FormsModule, RouterLink, Button, Select, DatePicker, Tag, Menu, Tabs, TabList, Tab, Dialog, InputText, TPipe, BookingDialog, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'appt.title' | t }}</h1><div class="sub">{{ day | d }} · {{ rows().length }}</div></div>
      <div class="toolbar">
        <p-button icon="pi pi-chevron-left" severity="secondary" [outlined]="true" (onClick)="shift(-1)" />
        <p-datepicker [(ngModel)]="dayDate" (onSelect)="pickDay()" dateFormat="dd/mm/yy" [showIcon]="true" appendTo="body" />
        <p-button icon="pi pi-chevron-right" severity="secondary" [outlined]="true" (onClick)="shift(1)" />
        <p-button [label]="'common.today' | t" severity="secondary" [text]="true" (onClick)="setDay(todayStr)" />
        <p-select [options]="practitioners()" [(ngModel)]="staffId" (onChange)="load()" optionLabel="name" optionValue="id" [showClear]="true" [placeholder]="'appt.allPractitioners' | t" appendTo="body" />
        @if (auth.can('appointments:create')) { <p-button [label]="'appt.new' | t" icon="pi pi-calendar-plus" (onClick)="openBooking()" /> }
      </div>
    </div>

    <p-tabs [value]="view()" (valueChange)="view.set($any($event))"><p-tablist>
      <p-tab value="day"><i class="pi pi-calendar"></i> {{ 'appt.day' | t }}</p-tab>
      <p-tab value="wait"><i class="pi pi-hourglass"></i> {{ 'appt.waitlist' | t }} <span class="pill">{{ waitlist().length }}</span></p-tab>
    </p-tablist></p-tabs>

    @if (view() === 'day') {
      <div class="cols">
        @for (g of grouped(); track g.name) {
          <div class="card flush col">
            <div class="col-head"><b>{{ g.name }}</b><span class="pill">{{ g.items.length }}</span></div>
            @for (a of g.items; track a.id) {
              <div class="appt" [class.done]="a.status === 'completed' || a.status === 'cancelled' || a.status === 'no_show'" [class.urgent]="a.isUrgent">
                <div class="t mono">{{ a.start }}<small>{{ a.end }}</small></div>
                <div class="b">
                  <a [routerLink]="['/patients', a.patient.id]"><b>{{ a.patient.name }}</b></a>
                  <div class="small muted">{{ a.patient.age }} {{ 'common.years' | t }} · {{ a.patient.phone | phone }}{{ a.reason ? ' · ' + a.reason : '' }}</div>
                  <div class="row wrap" style="gap: 6px; margin-top: 4px">
                    <p-tag [severity]="sev(a.status)" [value]="'appt.status.' + a.status | t" />
                    <span class="pill small">{{ 'appt.channels.' + a.channel | t }}</span>
                    @if (a.ticket) { <span class="pill small"><i class="pi pi-ticket"></i>{{ a.ticket.ticketNo }}</span> }
                    @if (a.isUrgent) { <p-tag severity="danger" [value]="'appt.urgent' | t" /> }
                  </div>
                </div>
                @if (menuFor(a).length) { <p-button icon="pi pi-ellipsis-v" [text]="true" [rounded]="true" severity="secondary" (onClick)="openMenu(a, m, $event)" /> }
              </div>
            }
          </div>
        } @empty { <div class="card empty" style="grid-column: 1/-1"><i class="pi pi-calendar"></i>{{ 'appt.noAppointment' | t }}</div> }
      </div>
    } @else {
      <div class="card flush">
        @for (w of waitlist(); track w.id) {
          <div class="wl"><div><a [routerLink]="['/patients', w.patient.id]"><b>{{ w.patient.name }}</b></a> <span class="muted mono small">{{ w.patient.patientNo }}</span>
            <div class="small muted">{{ w.practitioner ?? w.specialty ?? '—' }} · {{ 'appt.preferred' | t }} {{ w.preferredFrom | d }} → {{ w.preferredTo | d }}</div><div class="small">{{ w.reason }}</div></div>
            <span class="mono small">{{ w.patient.phone | phone }}</span></div>
        } @empty { <div class="empty">{{ 'common.none' | t }}</div> }
      </div>
    }
  </div>

  <p-menu #m [model]="menu()" [popup]="true" appendTo="body" />
  <app-booking-dialog [(visible)]="bookingOpen" [practitioners]="practitioners()" [presetPatientId]="presetPatient" [rescheduleId]="rescheduleId" [presetStaffId]="staffId" (saved)="booked()" />

  <p-dialog [(visible)]="cancelOpen" [modal]="true" [header]="'appt.cancel' | t" [style]="{ width: 'min(440px, 94vw)' }">
    <div class="field"><label>{{ 'appt.cancelReason' | t }}</label><input pInputText [(ngModel)]="cancelReason" /></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="cancelOpen.set(false)" /><p-button [label]="'common.confirm' | t" severity="danger" [disabled]="cancelReason.trim().length < 3" (onClick)="doCancel()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .cols { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); gap: 16px; margin-top: 16px; }
    .col-head { display: flex; justify-content: space-between; align-items: center; padding: 14px 16px; border-bottom: 1px solid var(--line); background: #fafbfc; }
    .appt { display: flex; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--line); align-items: flex-start; }
    .appt:last-child { border-bottom: 0; }
    .appt.done { opacity: .55; }
    .appt.urgent { box-shadow: inset 3px 0 0 var(--danger); }
    .appt .t { font-weight: 700; color: var(--brand); display: flex; flex-direction: column; width: 46px; }
    .appt .t small { color: var(--ink-soft); font-weight: 500; }
    .appt .b { flex: 1; min-width: 0; }
    .wl { display: flex; justify-content: space-between; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--line); }
    :host ::ng-deep .p-tabs { margin-top: 4px; }
  `],
})
export class Appointments {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmationService);
  private readonly route = inject(ActivatedRoute);
  readonly sev = sev;
  readonly todayStr = todayMg();
  day = this.todayStr;
  dayDate: Date | null = fromIso(this.day);
  staffId: string | null = null;
  readonly view = signal<'day' | 'wait'>('day');
  readonly rows = signal<Appt[]>([]);
  readonly waitlist = signal<Wait[]>([]);
  readonly practitioners = signal<Practitioner[]>([]);
  readonly bookingOpen = signal(false);
  readonly cancelOpen = signal(false);
  presetPatient: string | null = null;
  rescheduleId: string | null = null;
  cancelReason = '';
  current: Appt | null = null;

  readonly grouped = computed(() => {
    const g = new Map<string, Appt[]>();
    for (const a of this.rows()) { const k = a.practitioner.name; g.set(k, [...(g.get(k) ?? []), a]); }
    return [...g].map(([name, items]) => ({ name, items: items.sort((x, y) => x.start.localeCompare(y.start)) }));
  });
  readonly menu = signal<MenuItem[]>([]);

  constructor() {
    void this.api.get<Practitioner[]>('/practitioners').then((p) => this.practitioners.set(p));
    void this.load();
    void this.api.get<Wait[]>('/appointments/waitlist').then((w) => this.waitlist.set(w)).catch(() => undefined);
    const q = this.route.snapshot.queryParamMap;
    if (q.has('book')) { this.presetPatient = q.get('patientId'); setTimeout(() => this.bookingOpen.set(true), 50); }
  }

  async load() {
    const r = await this.api.get<Page<Appt>>('/appointments', { date: this.day, staffId: this.staffId, pageSize: 100 });
    this.rows.set(r.data);
  }
  setDay(d: string) { this.day = d; this.dayDate = fromIso(d); void this.load(); }
  pickDay() { this.setDay(isoDay(this.dayDate)!); }
  shift(n: number) { const d = fromIso(this.day)!; d.setDate(d.getDate() + n); this.setDay(isoDay(d)!); }
  openBooking() { this.rescheduleId = null; this.presetPatient = null; this.bookingOpen.set(true); }
  booked() { this.notify.ok(this.i18n.t('appt.created')); void this.load(); }

  menuFor(a: Appt): MenuItem[] {
    const t = (k: string) => this.i18n.t(k);
    const items: MenuItem[] = [];
    const upd = this.auth.can('appointments:update');
    if (a.status === 'requested' && this.auth.can('appointments:validate')) items.push({ label: t('appt.validate'), icon: 'pi pi-check-circle', command: () => this.act(a, 'validate') });
    if (upd && ['scheduled', 'requested'].includes(a.status)) items.push({ label: t('appt.confirm'), icon: 'pi pi-thumbs-up', command: () => this.act(a, 'confirm') });
    if (upd && this.auth.can('queue:manage') && ['scheduled', 'confirmed'].includes(a.status) && a.date === this.todayStr) items.push({ label: t('appt.checkIn'), icon: 'pi pi-sign-in', command: () => this.checkIn(a) });
    if (upd && ['scheduled', 'confirmed', 'requested'].includes(a.status)) {
      items.push({ label: t('appt.reschedule'), icon: 'pi pi-calendar', command: () => { this.rescheduleId = a.id; this.staffId = a.practitioner.id; this.bookingOpen.set(true); } });
      if (a.date <= this.todayStr) items.push({ label: t('appt.noShow'), icon: 'pi pi-user-minus', command: () => this.act(a, 'no-show') });
      items.push({ separator: true }, { label: t('appt.cancel'), icon: 'pi pi-times', styleClass: 'danger', command: () => { this.current = a; this.cancelReason = ''; this.cancelOpen.set(true); } });
    }
    return items;
  }

  openMenu(a: Appt, m: Menu, e: Event) { this.current = a; this.menu.set(this.menuFor(a)); m.toggle(e); }

  async act(a: Appt, what: 'validate' | 'confirm' | 'no-show') {
    await this.api.patch(`/appointments/${a.id}/${what}`, {});
    this.notify.ok(this.i18n.t('common.saved')); await this.load();
  }

  async checkIn(a: Appt) {
    const r = await this.api.post<{ ticket?: { ticketNo: string }; ticketNo?: string }>(`/appointments/${a.id}/check-in`, {});
    this.notify.ok(this.i18n.t('appt.ticketCreated', { no: r.ticket?.ticketNo ?? r.ticketNo ?? '' })); await this.load();
  }

  async doCancel() {
    if (!this.current) return;
    await this.api.patch(`/appointments/${this.current.id}/cancel`, { reason: this.cancelReason.trim() });
    this.cancelOpen.set(false); this.notify.ok(this.i18n.t('common.saved')); await this.load();
  }
}
