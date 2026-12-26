import { Component, OnDestroy, OnInit, computed, inject, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Menu } from 'primeng/menu';
import { SelectButton } from 'primeng/selectbutton';
import { Select } from 'primeng/select';
import type { MenuItem } from 'primeng/api';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { AdministrationDialogs, type Adm } from './administration';

export interface BedR {
  summary: { beds: number; available: number; occupied: number; cleaning: number; unavailable: number; occupancyRate: number };
  rooms: { id: string; roomNo: string; type: string; typeLabel: string; floor: string | null; department: string; dailyRate: number;
    beds: { id: string; label: string; status: string; occupant: { stayId: string; stayNo: string; name: string; age: number; sex: string; since: string; attendingDoctor: string | null } | null }[] }[];
}
interface StayRow {
  id: string; stayNo: string; status: string; admissionType: string; patient: { id: string; patientNo: string; name: string; age: number; sex: string }; department: string;
  bed: string | null; attendingDoctor: string | null; reason: string; requestedAt: string; admittedAt: string | null; dischargedAt: string | null; day: number | null;
  alertsToAcknowledge: number; lateAdministrations: number;
}
interface Round { late: number; items: (Adm & { stayId: string; patient: string; patientNo: string; bed: string })[] }
interface AlertRow { id: string; type: string; typeLabel: string; content: string; createdAt: string; author: string; stayId: string; patient: string }

/** Hospitalisation : plan des lits, séjours, tournée infirmière, alertes (CDC § 8). */
@Component({
  selector: 'app-hospital',
  imports: [FormsModule, RouterLink, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Menu, SelectButton, Select, AdministrationDialogs, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'hosp.title' | t }}</h1><div class="sub">{{ today | d }}</div></div>
      <div class="toolbar"><p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="reload()" /></div>
    </div>

    @if (beds(); as b) {
      <div class="grid cols-4" style="margin-bottom: 16px">
        <div class="card kpi"><span class="label"><span class="icon-bubble"><i class="pi pi-chart-pie"></i></span>{{ 'hosp.occupancy' | t }}</span><span class="value">{{ b.summary.occupancyRate }} %</span>
          <div class="bar"><span [style.width.%]="b.summary.occupancyRate"></span></div></div>
        <div class="card kpi"><span class="label"><span class="icon-bubble teal"><i class="pi pi-check"></i></span>{{ 'hosp.free' | t }}</span><span class="value">{{ b.summary.available }} / {{ b.summary.beds }}</span></div>
        <div class="card kpi"><span class="label"><span class="icon-bubble amber"><i class="pi pi-user"></i></span>{{ 'hosp.occupied' | t }}</span><span class="value">{{ b.summary.occupied }}</span></div>
        <div class="card kpi"><span class="label"><span class="icon-bubble rose"><i class="pi pi-bell"></i></span>{{ 'hosp.alerts' | t }}</span><span class="value">{{ alerts().length }}</span></div>
      </div>
    }

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        <p-tab value="beds"><i class="pi pi-th-large"></i> {{ 'hosp.beds' | t }}</p-tab>
        <p-tab value="stays"><i class="pi pi-list"></i> {{ 'hosp.stays' | t }} @if (requestedCount()) { <span class="pill warn">{{ requestedCount() }}</span> }</p-tab>
        @if (auth.can('nursing:read')) { <p-tab value="round"><i class="pi pi-clock"></i> {{ 'hosp.round' | t }} @if (round()?.late) { <span class="pill danger">{{ round()?.late }}</span> }</p-tab> }
        @if (auth.can('nursing:read')) { <p-tab value="alerts"><i class="pi pi-bell"></i> {{ 'hosp.alerts' | t }} <span class="pill">{{ alerts().length }}</span></p-tab> }
      </p-tablist>
      <p-tabpanels>
        <p-tabpanel value="beds">
          <div class="legend">@for (s of legend; track s) { <span><i class="dot {{ s }}"></i>{{ 'hosp.bedStatuses.' + s | t }}</span> }</div>
          <div class="rooms">
            @for (r of beds()?.rooms ?? []; track r.id) {
              <div class="card room">
                <div class="rh"><b>{{ 'hosp.room' | t }} {{ r.roomNo }}</b><span class="muted small">{{ r.typeLabel }}@if (r.floor) { · {{ 'hosp.floor' | t }} {{ r.floor }} }</span><span class="grow"></span><span class="small muted">{{ r.dailyRate | ar }}</span></div>
                <div class="bedlist">
                  @for (bd of r.beds; track bd.id) {
                    <div class="bed {{ bd.status }}" [class.click]="!!bd.occupant" (click)="bd.occupant && router.navigate(['/hospital/stays', bd.occupant.stayId])">
                      <div class="row"><i class="pi pi-inbox"></i><b class="grow">{{ bd.label }}</b>
                        @if (!bd.occupant && auth.can('hospital:admit', 'nursing:write', 'hospital:transfer')) { <p-button icon="pi pi-ellipsis-v" [text]="true" [rounded]="true" size="small" (onClick)="bedMenu($event, bd)" /> }</div>
                      @if (bd.occupant; as o) { <div class="occ">{{ o.name }}</div><div class="tiny">{{ o.age }} {{ 'common.years' | t }} · {{ 'hosp.day' | t: { n: dayOf(o.since) } }}</div>@if (o.attendingDoctor) { <div class="tiny muted">{{ o.attendingDoctor }}</div> } }
                      @else { <div class="tiny st">{{ 'hosp.bedStatuses.' + bd.status | t }}</div> }
                    </div>
                  }
                </div>
              </div>
            }
          </div>
          <p-menu #bm [model]="bedItems" [popup]="true" appendTo="body" />
        </p-tabpanel>

        <p-tabpanel value="stays">
          <div class="filters"><p-selectbutton [options]="stayOpts()" [(ngModel)]="stayStatus" optionLabel="label" optionValue="value" [allowEmpty]="false" (onChange)="loadStays()" /></div>
          <div class="card flush">
            @for (s of stays(); track s.id) {
              <a class="srow" [routerLink]="['/hospital/stays', s.id]">
                <span class="avatar-initials">{{ s.patient.name.split(' ')[0][0] }}{{ s.patient.name.split(' ')[1]?.[0] ?? '' }}</span>
                <div class="grow"><b>{{ s.patient.name }}</b> <span class="muted small mono">{{ s.patient.patientNo }} · {{ s.patient.age }} {{ 'common.years' | t }}</span>
                  <div class="small">{{ s.reason }}</div>
                  <div class="tiny muted"><span class="mono">{{ s.stayNo }}</span> · {{ s.attendingDoctor ?? '—' }} · {{ (s.admittedAt ?? s.requestedAt) | d: true }}</div></div>
                @if (s.bed) { <span class="pill"><i class="pi pi-inbox"></i>{{ s.bed }}</span> }
                @if (s.day) { <span class="pill">{{ 'hosp.day' | t: { n: s.day } }}</span> }
                @if (s.lateAdministrations) { <span class="pill danger"><i class="pi pi-clock"></i>{{ s.lateAdministrations }}</span> }
                @if (s.alertsToAcknowledge) { <span class="pill warn"><i class="pi pi-bell"></i>{{ s.alertsToAcknowledge }}</span> }
                <p-tag [severity]="sev(s.status)" [value]="'hosp.stayStatus.' + s.status | t" />
              </a>
            } @empty { <div class="empty">{{ 'common.noResult' | t }}</div> }
          </div>
        </p-tabpanel>

        <p-tabpanel value="round">
          <div class="filters"><p-select [options]="hourOpts" [(ngModel)]="hours" optionLabel="label" optionValue="value" (onChange)="loadRound()" /></div>
          <div class="card flush">
            @for (a of round()?.items ?? []; track a.id) {
              <div class="arow" [class.late]="a.late">
                <span class="time mono">{{ a.time }}</span>
                <div class="grow"><b>{{ a.drug.name }}</b> <span class="small">· {{ a.dose }} · {{ 'rx.routes.' + a.route | t }}</span>
                  @if (a.instructions) { <div class="tiny muted">{{ a.instructions }}</div> }
                  <div class="small"><a [routerLink]="['/hospital/stays', a.stayId]">{{ a.patient }}</a> <span class="muted">· {{ a.bed }}</span></div></div>
                @if (a.late) { <span class="pill danger">{{ 'hosp.late' | t }}</span> }
                <p-tag [severity]="sev(a.status)" [value]="'hosp.statusAdm.' + a.status | t" />
                @if (a.status === 'scheduled' && auth.can('nursing:administer')) {
                  <p-button size="small" [label]="'hosp.give' | t" icon="pi pi-check" (onClick)="adm.openGive(a)" [disabled]="!a.canGiveNow && !a.late" />
                  <p-button size="small" icon="pi pi-times" severity="secondary" [text]="true" (onClick)="adm.openNotGiven(a)" />
                }
              </div>
            } @empty { <div class="empty"><i class="pi pi-check-circle"></i>{{ 'hosp.noRound' | t }}</div> }
          </div>
        </p-tabpanel>

        <p-tabpanel value="alerts">
          <div class="card flush">
            @for (a of alerts(); track a.id) {
              <div class="arow">
                <span class="icon-bubble amber"><i class="pi pi-bell"></i></span>
                <div class="grow"><b><a [routerLink]="['/hospital/stays', a.stayId]">{{ a.patient }}</a></b> <span class="pill">{{ 'hosp.noteTypes.' + a.type | t }}</span>
                  <div>{{ a.content }}</div><div class="tiny muted">{{ a.author }} · {{ a.createdAt | d: true }}</div></div>
                <p-button size="small" [label]="'hosp.acknowledge' | t" icon="pi pi-check" [outlined]="true" (onClick)="ack(a)" />
              </div>
            } @empty { <div class="empty"><i class="pi pi-check-circle"></i>{{ 'common.none' | t }}</div> }
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>
  <app-administration-dialogs #adm (changed)="loadRound()" />`,
  styles: [`
    .bar { height: 5px; background: var(--bg); border-radius: 4px; overflow: hidden; margin-top: 6px; }
    .bar span { display: block; height: 100%; background: var(--brand); }
    .legend { display: flex; gap: 16px; flex-wrap: wrap; margin-bottom: 12px; font-size: 12.5px; color: var(--ink-soft); }
    .legend span { display: inline-flex; gap: 6px; align-items: center; }
    .dot { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
    .rooms { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(300px, 100%), 1fr)); gap: 14px; }
    .rh { display: flex; gap: 10px; align-items: baseline; margin-bottom: 10px; }
    .bedlist { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(130px, 100%), 1fr)); gap: 10px; }
    .bed { border-radius: 12px; padding: 10px 12px; border: 1px solid var(--line); min-height: 78px; }
    .bed.click { cursor: pointer; } .bed.click:hover { box-shadow: var(--shadow); }
    .bed .occ { font-weight: 600; font-size: 13px; margin-top: 4px; line-height: 1.25; }
    .tiny { font-size: 11.5px; } .bed .st { margin-top: 6px; }
    .available, .dot.available { background: #ecf7ee; border-color: #bfe3c6; } .dot.available { background: #3aa655; }
    .occupied { background: #eef2f9; border-color: #cbd6ea; color: var(--navy); } .dot.occupied { background: var(--navy); }
    .cleaning { background: #fff7ed; border-color: #fed7aa; } .dot.cleaning { background: #f59e0b; }
    .maintenance, .out_of_service { background: #f5f5f5; color: #888; } .dot.maintenance { background: #c0141a; } .dot.out_of_service { background: #999; }
    .reserved { background: #f0f7ff; } .dot.reserved { background: #60a5fa; }
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; }
    .srow, .arow { display: flex; gap: 12px; align-items: center; padding: 14px 18px; border-bottom: 1px solid var(--line); color: inherit; text-decoration: none; flex-wrap: wrap; }
    .srow:hover { background: color-mix(in srgb, var(--brand) 4%, white); }
    .srow:last-child, .arow:last-child { border-bottom: 0; }
    .arow.late { box-shadow: inset 4px 0 0 var(--alert); }
    .arow a { color: var(--brand); text-decoration: none; }
    .time { font-size: 1.1rem; font-weight: 700; color: var(--navy); min-width: 56px; }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class Hospital implements OnInit, OnDestroy {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  readonly router = inject(Router);
  readonly sev = sev;
  readonly today = new Date();
  readonly legend = ['available', 'occupied', 'cleaning', 'maintenance', 'out_of_service'];

  tab = sessionStorage.getItem('mhv.hospTab') ?? (this.auth.can('nursing:administer') ? 'round' : 'beds');
  readonly beds = signal<BedR | null>(null);
  readonly stays = signal<StayRow[]>([]);
  readonly requestedCount = signal(0);
  stayStatus = 'admitted';
  readonly round = signal<Round | null>(null);
  hours = 12;
  readonly hourOpts = [6, 12, 24].map((h) => ({ value: h, label: `${h} h` }));
  readonly alerts = signal<AlertRow[]>([]);
  bedItems: MenuItem[] = [];
  private readonly bm = viewChild<Menu>('bm');
  private timer?: ReturnType<typeof setInterval>;

  readonly stayOpts = computed(() => { this.i18n.lang(); return ['requested', 'admitted', 'discharged'].map((v) => ({ value: v, label: this.i18n.t(`hosp.stayStatus.${v}`) })); });

  ngOnInit() { void this.reload(); this.timer = setInterval(() => void this.reload(), 60_000); }
  ngOnDestroy() { clearInterval(this.timer); sessionStorage.setItem('mhv.hospTab', this.tab); }

  async reload() {
    await Promise.all([
      this.api.get<BedR>('/hospital/beds', undefined, { silent: true }).then((b) => this.beds.set(b)).catch(() => {}),
      this.loadStays(),
      this.api.get<StayRow[]>('/hospital/stays', { status: 'requested' }, { silent: true }).then((s) => this.requestedCount.set(s.length)).catch(() => {}),
      this.auth.can('nursing:read') ? this.loadRound() : Promise.resolve(),
      this.auth.can('nursing:read') ? this.api.get<AlertRow[]>('/hospital/alerts', undefined, { silent: true }).then((a) => this.alerts.set(a)).catch(() => {}) : Promise.resolve(),
    ]);
  }
  dayOf(since: string) { return Math.max(1, Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000) + 1); }
  async loadStays() { this.stays.set(await this.api.get<StayRow[]>('/hospital/stays', { status: this.stayStatus })); }
  async loadRound() { this.round.set(await this.api.get<Round>('/nursing/rounds', { hours: this.hours }, { silent: true }).catch(() => null)); }

  bedMenu(e: { originalEvent?: Event } | Event, bed: { id: string; status: string }) {
    const ev = (e as { originalEvent?: Event }).originalEvent ?? (e as Event);
    ev.stopPropagation();
    this.bedItems = ['available', 'cleaning', 'maintenance', 'out_of_service'].filter((s) => s !== bed.status)
      .map((s) => ({ label: this.i18n.t(`hosp.bedStatuses.${s}`), command: () => void this.setBed(bed.id, s) }));
    this.bm()?.toggle(ev);
  }
  async setBed(id: string, status: string) {
    await this.api.patch(`/hospital/beds/${id}/status`, { status });
    this.notify.ok(this.i18n.t('hosp.bedUpdated')); await this.reload();
  }
  async ack(a: AlertRow) { await this.api.patch(`/nursing/notes/${a.id}/acknowledge`, {}); this.notify.ok(this.i18n.t('hosp.acknowledged')); await this.reload(); }
}
