import { Component, OnDestroy, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { Select } from 'primeng/select';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { AutoComplete, type AutoCompleteCompleteEvent } from 'primeng/autocomplete';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import type { Practitioner } from '../appointments/booking-dialog';

interface Ticket {
  id: string; ticketNo: string; status: string; priority: string; triageLevel: number | null; reason: string | null;
  patient: { id: string; patientNo: string; name: string; age: number; sex: string }; doctor: { id: string; name: string; specialty: string | null } | null;
  arrivedTime: string; callCount: number; waitingMinutes: number | null; position: number | null;
}
interface QueueR { date: string; counts: { waiting: number; called: number; inConsultation: number }; tickets: Ticket[] }
interface PatientHit { id: string; patientNo: string; lastName: string; firstName: string; age: number }

@Component({
  selector: 'app-queue',
  imports: [FormsModule, RouterLink, Button, Select, Tag, Dialog, InputText, AutoComplete, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'queue.title' | t }}</h1><div class="sub">{{ data()?.date | d }}</div></div>
      <div class="toolbar">
        <p-select [options]="practitioners()" [(ngModel)]="staffId" (onChange)="load()" optionLabel="name" optionValue="id" [showClear]="true" [placeholder]="'queue.allDoctors' | t" appendTo="body" />
        <p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="load()" />
        <p-button icon="pi pi-desktop" severity="secondary" [outlined]="true" routerLink="/display" target="_blank" [label]="'nav.display' | t" />
        @if (auth.can('queue:manage')) {
          <p-button [label]="'queue.newTicket' | t" icon="pi pi-ticket" severity="secondary" (onClick)="ticketOpen.set(true)" />
          <p-button [label]="'queue.callNext' | t" icon="pi pi-megaphone" (onClick)="callNext()" [disabled]="!data()?.counts?.waiting" />
        }
      </div>
    </div>

    <div class="grid cols-3" style="margin-bottom: 18px">
      <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-users"></i></span>{{ 'queue.waiting' | t }}</span><span class="value">{{ data()?.counts?.waiting ?? 0 }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-megaphone"></i></span>{{ 'queue.called' | t }}</span><span class="value">{{ data()?.counts?.called ?? 0 }}</span></div>
      <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-heart"></i></span>{{ 'queue.inConsultation' | t }}</span><span class="value">{{ data()?.counts?.inConsultation ?? 0 }}</span></div>
    </div>

    <div class="lanes">
      @for (lane of lanes(); track lane.key) {
        <div class="lane">
          <div class="lane-head"><span class="dot {{ lane.key }}"></span>{{ 'queue.status.' + lane.key | t }}<span class="pill">{{ lane.items.length }}</span></div>
          @for (tk of lane.items; track tk.id) {
            <div class="ticket card" [class.emergency]="tk.priority === 'emergency' || tk.priority === 'urgent'">
              <div class="row"><span class="no mono">{{ tk.ticketNo }}</span><span class="spacer"></span>
                @if (tk.priority !== 'normal') { <p-tag [severity]="sev(tk.priority)" [value]="'queue.priorities.' + tk.priority | t" /> }</div>
              <a [routerLink]="['/patients', tk.patient.id]"><b>{{ tk.patient.name }}</b></a>
              <div class="small muted">{{ tk.patient.age }} {{ 'common.years' | t }} · {{ tk.doctor?.name ?? '—' }}</div>
              @if (tk.reason) { <div class="small">{{ tk.reason }}</div> }
              <div class="row small muted" style="margin-top: 6px"><i class="pi pi-clock"></i>{{ tk.arrivedTime }}
                @if (tk.waitingMinutes !== null) { <span>· {{ tk.waitingMinutes }} {{ 'common.minutes' | t }}</span> }
                @if (tk.callCount > 1) { <span>· ×{{ tk.callCount }}</span> }</div>
              @if (auth.can('queue:manage')) {
                <div class="acts">
                  @switch (tk.status) {
                    @case ('waiting') { <p-button size="small" [label]="'queue.callNext' | t" icon="pi pi-megaphone" [text]="true" (onClick)="callNext(tk.doctor?.id)" />
                      <p-button size="small" icon="pi pi-directions" [text]="true" severity="secondary" (onClick)="openTransfer(tk)" [title]="'queue.transfer' | t" /> }
                    @case ('called') { <p-button size="small" [label]="'queue.start' | t" icon="pi pi-play" [text]="true" (onClick)="act(tk, 'start')" />
                      <p-button size="small" [label]="'queue.recall' | t" icon="pi pi-replay" [text]="true" severity="secondary" (onClick)="act(tk, 'recall')" />
                      <p-button size="small" [label]="'queue.absent' | t" [text]="true" severity="danger" (onClick)="act(tk, 'absent')" /> }
                    @case ('in_consultation') { <p-button size="small" [label]="'queue.finish' | t" icon="pi pi-check" [text]="true" (onClick)="act(tk, 'finish')" /> }
                  }
                </div>
              }
            </div>
          } @empty { <div class="lane-empty">—</div> }
        </div>
      }
    </div>
  </div>

  <p-dialog [(visible)]="ticketOpen" [modal]="true" [header]="'queue.newTicket' | t" [style]="{ width: 'min(520px, 94vw)' }">
    <div class="stack">
      <div class="field"><label>{{ 'appt.choosePatient' | t }}</label>
        <p-autocomplete [(ngModel)]="patient" [suggestions]="hits()" (completeMethod)="find($event)" optionLabel="label" [forceSelection]="true" appendTo="body" [delay]="250" [placeholder]="'appt.searchPatient' | t" /></div>
      <div class="field"><label>{{ 'queue.doctor' | t }}</label><p-select [options]="practitioners()" [(ngModel)]="newStaff" optionLabel="name" optionValue="id" [showClear]="true" appendTo="body" /></div>
      <div class="field"><label>{{ 'queue.priority' | t }}</label><p-select [options]="priorities()" [(ngModel)]="priority" optionLabel="label" optionValue="value" appendTo="body" /></div>
      <div class="field"><label>{{ 'common.reason' | t }}</label><input pInputText [(ngModel)]="reason" /></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="ticketOpen.set(false)" /><p-button [label]="'common.save' | t" icon="pi pi-ticket" [disabled]="!patient" (onClick)="createTicket()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="transferOpen" [modal]="true" [header]="'queue.transfer' | t" [style]="{ width: 'min(440px, 94vw)' }">
    <div class="stack"><div class="field"><label>{{ 'queue.doctor' | t }}</label><p-select [options]="practitioners()" [(ngModel)]="transferStaff" optionLabel="name" optionValue="id" appendTo="body" /></div>
      <div class="field"><label>{{ 'common.reason' | t }}</label><input pInputText [(ngModel)]="reason" /></div></div>
    <ng-template #footer><p-button [label]="'common.confirm' | t" [disabled]="!transferStaff" (onClick)="doTransfer()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .lanes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
    @media (max-width: 1000px) { .lanes { grid-template-columns: 1fr; } }
    .lane { background: #eef2f6; border-radius: 16px; padding: 12px; min-height: 240px; }
    .lane-head { display: flex; align-items: center; gap: 8px; font-weight: 700; padding: 4px 6px 12px; color: var(--brand-ink); }
    .lane-head .pill { margin-left: auto; background: white; }
    .dot { width: 10px; height: 10px; border-radius: 50%; } .dot.waiting { background: #3b82f6; } .dot.called { background: #f59e0b; } .dot.in_consultation { background: var(--accent); }
    .ticket { padding: 12px 14px; margin-bottom: 10px; }
    .ticket.emergency { box-shadow: inset 4px 0 0 var(--danger), var(--shadow); }
    .ticket .no { font-size: 1.25rem; font-weight: 800; color: var(--brand); letter-spacing: .02em; }
    .acts { display: flex; flex-wrap: wrap; gap: 2px; border-top: 1px solid var(--line); margin-top: 10px; padding-top: 6px; }
    .lane-empty { text-align: center; color: var(--ink-soft); padding: 26px; }
  `],
})
export class Queue implements OnDestroy {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly route = inject(ActivatedRoute);
  readonly sev = sev;
  readonly data = signal<QueueR | null>(null);
  readonly practitioners = signal<Practitioner[]>([]);
  readonly hits = signal<(PatientHit & { label: string })[]>([]);
  readonly ticketOpen = signal(false);
  readonly transferOpen = signal(false);
  staffId: string | null = null;
  patient: (PatientHit & { label: string }) | null = null;
  newStaff: string | null = null;
  priority = 'normal';
  reason = '';
  transferStaff: string | null = null;
  private transferTicket: Ticket | null = null;
  private timer = setInterval(() => void this.load(true), 15_000);

  readonly lanes = computed(() => {
    const t = this.data()?.tickets ?? [];
    return ['waiting', 'called', 'in_consultation'].map((key) => ({ key, items: t.filter((x) => x.status === key) }));
  });
  readonly priorities = computed(() => { this.i18n.lang(); return ['normal', 'priority', 'urgent', 'emergency'].map((v) => ({ value: v, label: this.i18n.t('queue.priorities.' + v) })); });

  constructor() {
    void this.api.get<Practitioner[]>('/practitioners').then((p) => this.practitioners.set(p));
    void this.load();
    const q = this.route.snapshot.queryParamMap;
    if (q.has('walkin')) {
      const pid = q.get('patientId');
      if (pid) void this.api.get<PatientHit>(`/patients/${pid}`).then((p) => (this.patient = { ...p, label: `${p.lastName} ${p.firstName} · ${p.patientNo}` }));
      setTimeout(() => this.ticketOpen.set(true), 50);
    }
  }
  ngOnDestroy() { clearInterval(this.timer); }

  async load(silent = false) { this.data.set(await this.api.get<QueueR>('/queue', { staffId: this.staffId }, { silent })); }

  async callNext(staffId?: string | null) {
    const r = await this.api.post<{ ticketNo?: string; ticket?: { ticketNo: string } }>('/queue/call-next', { staffId: staffId ?? this.staffId ?? undefined });
    this.notify.ok(this.i18n.t('queue.nextCalled', { no: r.ticket?.ticketNo ?? r.ticketNo ?? '' })); await this.load();
  }

  async act(tk: Ticket, what: 'start' | 'finish' | 'recall' | 'absent') { await this.api.patch(`/queue/tickets/${tk.id}/${what}`, {}); await this.load(); }

  async find(e: AutoCompleteCompleteEvent) {
    const r = await this.api.get<Page<PatientHit>>('/patients', { q: e.query, pageSize: 8 }, { silent: true });
    this.hits.set(r.data.map((p) => ({ ...p, label: `${p.lastName} ${p.firstName} · ${p.patientNo}` })));
  }

  async createTicket() {
    const r = await this.api.post<{ ticketNo?: string }>('/queue/tickets', { patientId: this.patient!.id, staffId: this.newStaff ?? undefined, priority: this.priority, reason: this.reason || undefined });
    this.ticketOpen.set(false); this.patient = null; this.reason = ''; this.priority = 'normal';
    this.notify.ok(`${this.i18n.t('queue.newTicket')} ${r.ticketNo ?? ''}`); await this.load();
  }

  openTransfer(tk: Ticket) { this.transferTicket = tk; this.transferStaff = null; this.reason = ''; this.transferOpen.set(true); }
  async doTransfer() {
    await this.api.post(`/queue/tickets/${this.transferTicket!.id}/transfer`, { staffId: this.transferStaff, reason: this.reason || undefined });
    this.transferOpen.set(false); await this.load();
  }
}
