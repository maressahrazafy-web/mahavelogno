import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { Checkbox } from 'primeng/checkbox';
import { DatePicker } from 'primeng/datepicker';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { CurrentPatient } from '../../core/current-patient';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer } from '../../shared/print';
import { RxBuilder } from '../../shared/rx-builder';
import { isoDay } from '../patients/models';
import { AdministrationDialogs, type Adm } from './administration';
import type { BedR } from './hospital';

interface Stay {
  id: string; stayNo: string; status: string; admissionType: string; reason: string; department: { code: string; name: string };
  patient: { id: string; patientNo: string; name: string; age: number; sex: string; allergies: string[] }; requestedBy: string | null; attendingDoctor: string | null;
  requestedAt: string; plannedAdmissionAt: string | null; admittedAt: string | null; day: number | null;
  bed: { bedId: string; room: string; label: string; type: string; since: string; dailyRate: number } | null;
  bedHistory: { room: string; label: string; from: string; to: string | null; reason: string | null }[];
  prescriptions: { id: string; prescriptionNo: string; status: string; issuedAt: string; prescriber: string; lines: { id: string; drug: string; dose: string; frequency: string; route: string; isPrn: boolean; durationDays: number | null }[] }[];
  administrationsToday: { scheduled: number; given: number }; lateAdministrations: number;
  carePlan: { id: string; description: string; frequency: string; act: string | null; status: string; startAt: string; endAt: string | null; prescribedBy: string | null }[];
  nursingActs: { id: string; description: string; act: string | null; nurse: string; performedAt: string; notes: string | null }[];
  notes: { id: string; type: string; content: string; author: string; createdAt: string; notifyDoctor: boolean; acknowledgedBy: string | null; acknowledgedAt: string | null }[];
  vitals: { measuredAt: string; temperatureC: number | null; heartRate: number | null; systolicBp: number | null; diastolicBp: number | null; spo2: number | null; respRate: number | null; glycemiaGL: number | null }[];
  bill: { invoiceId: string; invoiceNo: string; status: string; total: number; patientShare: number; amountPaid: number } | null;
  dischargedAt: string | null; dischargeType: string | null; dischargeSummary: string | null; dischargedBy: string | null;
}

/** Séjour hospitalier : plan d'administration, soins, transmissions, prescriptions, lit, sortie. */
@Component({
  selector: 'app-stay',
  imports: [FormsModule, RouterLink, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, Select, Checkbox, DatePicker, Textarea, Skeleton, RxBuilder, AdministrationDialogs, TPipe, ...FORMAT_PIPES],
  template: `
  @if (s(); as s) {
  <div class="page">
    <a routerLink="/hospital" class="back"><i class="pi pi-arrow-left"></i> {{ 'hosp.title' | t }}</a>
    <div class="card head">
      <span class="avatar-initials lg">{{ s.patient.name.split(' ')[0][0] }}{{ s.patient.name.split(' ')[1]?.[0] ?? '' }}</span>
      <div class="id">
        <div class="row wrap"><h1>{{ s.patient.name }}</h1><p-tag [severity]="sev(s.status)" [value]="'hosp.stayStatus.' + s.status | t" />
          @if (s.day) { <span class="pill">{{ 'hosp.day' | t: { n: s.day } }}</span> }
          @if (s.bed) { <span class="pill ok"><i class="pi pi-inbox"></i>{{ 'hosp.room' | t }} {{ s.bed.room }} · {{ s.bed.label }}</span> }</div>
        <div class="meta"><span class="mono">{{ s.patient.patientNo }}</span><span>{{ s.patient.age }} {{ 'common.years' | t }}</span>
          <span class="mono">{{ s.stayNo }}</span><span>{{ 'hosp.admissionTypes.' + s.admissionType | t }}</span>
          <span><i class="pi pi-user-edit"></i> {{ s.attendingDoctor ?? '—' }}</span>
          @if (s.admittedAt) { <span><i class="pi pi-clock"></i> {{ 'hosp.admittedAt' | t }} {{ s.admittedAt | d: true }}</span> }</div>
        <div class="small" style="margin-top: 6px">{{ s.reason }}</div>
      </div>
      <div class="acts">
        @if (s.status === 'requested') {
          @if (auth.can('hospital:request', 'hospital:admit')) { <p-button [label]="'hosp.cancelStay' | t" severity="danger" [text]="true" (onClick)="reasonFor.set('cancel')" /> }
          @if (auth.can('hospital:admit')) { <p-button [label]="'hosp.admit' | t" icon="pi pi-sign-in" (onClick)="openBeds('admit')" /> }
        }
        @if (s.status === 'admitted') {
          @if (auth.can('hospital:transfer')) { <p-button [label]="'hosp.transfer' | t" icon="pi pi-arrow-right-arrow-left" severity="secondary" [outlined]="true" (onClick)="openBeds('transfer')" /> }
          @if (auth.can('hospital:discharge')) { <p-button [label]="'hosp.discharge' | t" icon="pi pi-sign-out" (onClick)="dischargeOpen.set(true)" /> }
        }
        @if (s.status === 'discharged') { <p-button [label]="'hosp.dischargeLetter' | t" icon="pi pi-print" severity="secondary" [outlined]="true" (onClick)="printer.open('discharge-letter', s.id)" /> }
        @if (s.bill && auth.can('billing:read')) { <p-button [label]="'hosp.bill'| t" icon="pi pi-receipt" severity="secondary" [text]="true" [routerLink]="['/billing/invoices', s.bill.invoiceId]" /> }
      </div>
    </div>

    @if (s.patient.allergies.length) { <div class="alert-strip danger"><i class="pi pi-exclamation-triangle"></i><b>{{ 'hosp.allergies' | t }} :</b>@for (a of s.patient.allergies; track a) { <span class="pill danger">{{ a }}</span> }</div> }
    @if (s.dischargeSummary) { <div class="alert-strip info"><i class="pi pi-sign-out"></i><div><b>{{ 'hosp.dischargeTypes.' + s.dischargeType | t }}</b> · {{ s.dischargedAt | d: true }}<div class="pre small">{{ s.dischargeSummary }}</div></div></div> }

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        @if (auth.can('nursing:read')) { <p-tab value="mar"><i class="pi pi-clock"></i> {{ 'hosp.mar' | t }} @if (s.lateAdministrations) { <span class="pill danger">{{ s.lateAdministrations }}</span> }</p-tab> }
        <p-tab value="care"><i class="pi pi-heart"></i> {{ 'hosp.carePlan' | t }}</p-tab>
        <p-tab value="notes"><i class="pi pi-comments"></i> {{ 'hosp.notes' | t }} <span class="pill">{{ s.notes.length }}</span></p-tab>
        <p-tab value="rx"><i class="pi pi-file"></i> {{ 'hosp.prescriptions' | t }}</p-tab>
        <p-tab value="vitals"><i class="pi pi-wave-pulse"></i> {{ 'hosp.vitals' | t }}</p-tab>
      </p-tablist>
      <p-tabpanels>
        <p-tabpanel value="mar">
          <div class="filters"><p-datepicker [(ngModel)]="marDay" dateFormat="dd/mm/yy" [showIcon]="true" (onSelect)="loadMar()" />
            @if (s.administrationsToday.scheduled !== undefined) { <span class="small muted">{{ s.administrationsToday.given ?? 0 }} / {{ (s.administrationsToday.given ?? 0) + (s.administrationsToday.scheduled ?? 0) }}</span> }</div>
          <div class="card flush">
            @for (a of mar(); track a.id) {
              <div class="arow" [class.late]="a.late" [class.done]="a.status !== 'scheduled'">
                <span class="time mono">{{ a.time }}</span>
                <div class="grow"><b>{{ a.drug.name }}</b> <span class="small">· {{ a.dose }} · {{ 'rx.routes.' + a.route | t }}</span>
                  @if (a.instructions) { <div class="tiny muted">{{ a.instructions }}</div> }
                  @if (a.administeredBy) { <div class="tiny muted">{{ a.administeredBy }} · {{ a.administeredAt | hm }} @if (a.doseGiven) { · {{ a.doseGiven }} }
                    @if (a.patientChecked) { <i class="pi pi-id-card ok-i" [title]="'hosp.checked' | t"></i> } @if (a.drugChecked) { <i class="pi pi-qrcode ok-i"></i> }</div> }
                  @if (a.notes) { <div class="tiny">{{ a.notes }}</div> }</div>
                @if (a.late) { <span class="pill danger">{{ 'hosp.late' | t }}</span> }
                <p-tag [severity]="sev(a.status)" [value]="'hosp.statusAdm.' + a.status | t" />
                @if (a.status === 'scheduled' && s.status === 'admitted' && auth.can('nursing:administer')) {
                  <p-button size="small" [label]="'hosp.give' | t" icon="pi pi-check" (onClick)="adm.openGive(a)" [disabled]="!a.canGiveNow && !a.late" />
                  <p-button size="small" icon="pi pi-times" severity="secondary" [text]="true" (onClick)="adm.openNotGiven(a)" />
                }
              </div>
            } @empty { <div class="empty">{{ 'common.none' | t }}</div> }
          </div>
          @if (prnLines().length && s.status === 'admitted' && auth.can('nursing:administer')) {
            <div class="card" style="margin-top: 14px"><div class="card-title"><h3>{{ 'hosp.prn' | t }}</h3></div>
              @for (l of prnLines(); track l.id) { <div class="line"><b class="grow">{{ l.drug }}</b><span class="small">{{ l.dose }} · {{ l.frequency }}</span>
                <p-button size="small" [label]="'hosp.givePrn' | t" icon="pi pi-check" [outlined]="true" (onClick)="openPrn(l)" /></div> }</div>
          }
        </p-tabpanel>

        <p-tabpanel value="care">
          <div class="grid cols-2">
            <div class="card">
              <div class="card-title"><h3>{{ 'hosp.carePlan' | t }}</h3></div>
              @for (c of s.carePlan; track c.id) {
                <div class="line" [class.off]="c.status !== 'active'"><div class="grow"><b>{{ c.description }}</b><div class="small muted">{{ c.frequency }}@if (c.prescribedBy) { · {{ c.prescribedBy }} }</div></div>
                  @if (c.status === 'active' && s.status === 'admitted') {
                    @if (auth.can('nursing:write')) { <p-button size="small" icon="pi pi-check" [label]="'hosp.addAct' | t" [text]="true" (onClick)="doAct(c.id, c.description)" /> }
                    @if (auth.can('nursing:write', 'hospital:discharge')) { <p-button size="small" icon="pi pi-stop-circle" severity="danger" [text]="true" [ariaLabel]="'hosp.stopCare' | t" (onClick)="stopFor.set(c.id)" /> }
                  } @else { <span class="pill">{{ c.status }}</span> }</div>
              } @empty { <div class="muted">{{ 'common.none' | t }}</div> }
              @if (s.status === 'admitted' && auth.can('nursing:write', 'hospital:discharge')) {
                <div class="add"><input pInputText [(ngModel)]="careDesc" [placeholder]="'hosp.careDesc' | t" class="grow" /><input pInputText [(ngModel)]="careFreq" [placeholder]="'hosp.frequency' | t" />
                  <p-button icon="pi pi-plus" [disabled]="!careDesc.trim() || !careFreq.trim()" (onClick)="addCare()" /></div>
              }
            </div>
            <div class="card">
              <div class="card-title"><h3>{{ 'hosp.nursingActs' | t }}</h3></div>
              @if (s.status === 'admitted' && auth.can('nursing:write')) {
                <div class="add"><input pInputText [(ngModel)]="actDesc" [placeholder]="'hosp.addAct' | t" class="grow" /><p-button icon="pi pi-plus" [disabled]="!actDesc.trim()" (onClick)="doAct(undefined, actDesc)" /></div>
              }
              @for (a of s.nursingActs.slice(0, 20); track a.id) { <div class="line"><div class="grow">{{ a.description }}@if (a.notes) { <div class="tiny muted">{{ a.notes }}</div> }</div><span class="tiny muted">{{ a.nurse }} · {{ a.performedAt | d: true }}</span></div> }
              <div class="section-label" style="margin-top: 14px">{{ 'hosp.history' | t }}</div>
              @for (h of s.bedHistory; track $index) { <div class="line small"><b>{{ h.room }} · {{ h.label }}</b><span class="muted">{{ h.from | d: true }} → {{ h.to ? (h.to | d: true) : '…' }}</span><span class="tiny">{{ h.reason }}</span></div> }
            </div>
          </div>
        </p-tabpanel>

        <p-tabpanel value="notes">
          @if (s.status === 'admitted' && auth.can('nursing:write', 'records:write')) {
            <div class="card">
              <div class="row wrap"><p-select [options]="noteOpts()" [(ngModel)]="noteType" optionLabel="label" optionValue="value" appendTo="body" />
                <label class="chk"><p-checkbox [binary]="true" [(ngModel)]="notify2" /> {{ 'hosp.notifyDoctor' | t }}</label></div>
              <textarea pTextarea [(ngModel)]="noteText" rows="3" class="w-full" style="margin-top: 8px" [placeholder]="'hosp.addNote' | t"></textarea>
              <div class="row end"><p-button [label]="'common.save' | t" icon="pi pi-send" [disabled]="noteText.trim().length < 3" (onClick)="addNote()" /></div>
            </div>
          }
          <div class="card" style="margin-top: 14px">
            @for (n of s.notes; track n.id) {
              <div class="note {{ n.type }}"><div class="row wrap"><span class="pill">{{ 'hosp.noteTypes.' + n.type | t }}</span><span class="small muted">{{ n.author }} · {{ n.createdAt | d: true }}</span>
                @if (n.notifyDoctor && !n.acknowledgedAt) { <span class="grow"></span><p-button size="small" [label]="'hosp.acknowledge' | t" icon="pi pi-check" [outlined]="true" (onClick)="ack(n.id)" /> }
                @if (n.acknowledgedBy) { <span class="tiny muted"><i class="pi pi-check"></i> {{ n.acknowledgedBy }}</span> }</div>
                <div class="pre">{{ n.content }}</div></div>
            } @empty { <div class="muted">{{ 'common.none' | t }}</div> }
          </div>
        </p-tabpanel>

        <p-tabpanel value="rx">
          @if (s.status === 'admitted' && auth.can('prescriptions:create')) {
            <div class="card"><div class="card-title"><h3>{{ 'hosp.newRx' | t }}</h3></div>
              <app-rx-builder [url]="'/hospital/stays/' + s.id + '/prescriptions'" [patientId]="s.patient.id" (done)="load(); loadMar()" /></div>
          }
          <div class="card" style="margin-top: 14px">
            @for (p of s.prescriptions; track p.id) {
              <div class="rxd"><div class="row wrap"><b class="mono">{{ p.prescriptionNo }}</b><p-tag [severity]="sev(p.status)" [value]="'rx.status.' + p.status | t" />
                <span class="small muted">{{ p.issuedAt | d: true }} · {{ p.prescriber }}</span></div>
                <ul>@for (l of p.lines; track l.id) { <li><b>{{ l.drug }}</b> — {{ l.dose }} · {{ l.frequency }} · {{ 'rx.routes.' + l.route | t }}@if (l.isPrn) { <span class="pill">{{ 'hosp.prn' | t }}</span> }</li> }</ul></div>
            } @empty { <div class="muted">{{ 'common.none' | t }}</div> }
          </div>
        </p-tabpanel>

        <p-tabpanel value="vitals">
          <div class="card flush">
            <table class="vt"><thead><tr><th>{{ 'vitals.measuredAt' | t }}</th><th>{{ 'vitals.bp' | t }}</th><th>{{ 'vitals.heartRate' | t }}</th><th>{{ 'vitals.temperature' | t }}</th><th>{{ 'vitals.spo2' | t }}</th><th>{{ 'vitals.glycemia' | t }}</th></tr></thead>
              <tbody>@for (v of s.vitals; track $index) { <tr><td>{{ v.measuredAt | d: true }}</td>
                <td class="mono" [class.flag]="(v.systolicBp ?? 0) >= 140">{{ v.systolicBp ?? '—' }}/{{ v.diastolicBp ?? '—' }}</td><td class="mono">{{ v.heartRate ?? '—' }}</td>
                <td class="mono" [class.flag]="(v.temperatureC ?? 0) >= 38">{{ v.temperatureC ?? '—' }}</td><td class="mono" [class.flag]="v.spo2 !== null && v.spo2 < 94">{{ v.spo2 ?? '—' }}</td><td class="mono">{{ v.glycemiaGL ?? '—' }}</td></tr> }
                @empty { <tr><td colspan="6"><div class="empty">{{ 'common.none' | t }}</div></td></tr> }</tbody></table>
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>

  <app-administration-dialogs #adm (changed)="loadMar(); load()" />

  <p-dialog [visible]="!!bedMode()" (visibleChange)="!$event && bedMode.set(null)" [modal]="true" [header]="(bedMode() === 'admit' ? 'hosp.admit' : 'hosp.transfer') | t" [style]="{ width: 'min(620px, 96vw)' }">
    <div class="small muted" style="margin-bottom: 8px">{{ 'hosp.chooseBed' | t }}</div>
    <div class="freebeds">
      @for (b of freeBeds(); track b.id) { <button type="button" class="fb" [class.on]="bedId === b.id" (click)="bedId = b.id"><b>{{ b.label }}</b><span class="tiny">{{ b.room }} · {{ b.rate | ar }}</span></button> }
      @empty { <div class="muted">{{ 'common.none' | t }}</div> }
    </div>
    @if (bedMode() === 'transfer') { <div class="field" style="margin-top: 12px"><label>{{ 'hosp.transferReason' | t }}</label><input pInputText [(ngModel)]="reason" /></div> }
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="bedMode.set(null)" />
      <p-button [label]="'common.confirm' | t" [disabled]="!bedId || (bedMode() === 'transfer' && reason.trim().length < 3)" (onClick)="doBed()" /></ng-template>
  </p-dialog>

  <p-dialog [(visible)]="dischargeOpen" [modal]="true" [header]="'hosp.discharge' | t" [style]="{ width: 'min(560px, 96vw)' }">
    <div class="stack">
      <div class="field"><label>{{ 'hosp.dischargeType' | t }}</label><p-select [options]="dischargeOpts()" [(ngModel)]="dischargeType" optionLabel="label" optionValue="value" appendTo="body" /></div>
      <div class="field"><label>{{ 'hosp.dischargeSummary' | t }}</label><textarea pTextarea [(ngModel)]="summary" rows="6" [autoResize]="true"></textarea></div>
    </div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="dischargeOpen.set(false)" />
      <p-button [label]="'hosp.discharge' | t" icon="pi pi-sign-out" [disabled]="summary.trim().length < 10" (onClick)="discharge()" /></ng-template>
  </p-dialog>

  <p-dialog [visible]="!!reasonFor() || !!stopFor()" (visibleChange)="!$event && (reasonFor.set(null) || stopFor.set(null))" [modal]="true" [header]="(stopFor() ? 'hosp.stopCare' : 'hosp.cancelStay') | t" [style]="{ width: 'min(440px, 96vw)' }">
    <div class="field"><label>{{ 'common.reason' | t }}</label><textarea pTextarea [(ngModel)]="reason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="reasonFor.set(null); stopFor.set(null)" />
      <p-button [label]="'common.confirm' | t" severity="danger" [disabled]="reason.trim().length < 3" (onClick)="doReason()" /></ng-template>
  </p-dialog>

  <p-dialog [visible]="!!prn()" (visibleChange)="!$event && prn.set(null)" [modal]="true" [header]="('hosp.givePrn' | t) + ' · ' + (prn()?.drug ?? '')" [style]="{ width: 'min(440px, 96vw)' }">
    <div class="stack"><div class="field"><label>{{ 'hosp.doseGiven' | t }}</label><input pInputText [(ngModel)]="prnDose" /></div>
      <div class="field"><label>{{ 'common.notes' | t }}</label><input pInputText [(ngModel)]="reason" /></div></div>
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="prn.set(null)" /><p-button [label]="'hosp.give' | t" icon="pi pi-check" (onClick)="givePrn()" /></ng-template>
  </p-dialog>
  } @else { <div class="page"><p-skeleton height="120px" styleClass="mb-3" /><p-skeleton height="360px" /></div> }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1 1 420px; min-width: 0; } .head h1 { font-size: 1.45rem; }
    .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .acts { display: flex; gap: 8px; flex-wrap: wrap; margin-left: auto; }
    .alert-strip { margin-bottom: 12px; align-items: center; flex-wrap: wrap; }
    .filters { display: flex; gap: 12px; align-items: center; margin-bottom: 12px; }
    .arow { display: flex; gap: 12px; align-items: center; padding: 12px 18px; border-bottom: 1px solid var(--line); flex-wrap: wrap; }
    .arow:last-child { border-bottom: 0; } .arow.late { box-shadow: inset 4px 0 0 var(--alert); } .arow.done { background: #fbfcfb; }
    .time { font-size: 1.1rem; font-weight: 700; color: var(--navy); min-width: 56px; }
    .tiny { font-size: 11.5px; margin-top: 2px; } .ok-i { color: var(--brand); margin-left: 6px; }
    .line.off { opacity: .5; }
    .add { display: flex; gap: 8px; margin-top: 12px; flex-wrap: wrap; } .add .grow { min-width: 180px; }
    .note { padding: 10px 0; border-bottom: 1px dashed var(--line); } .note:last-child { border: 0; }
    .note.alert .pill, .note.incident .pill { background: #fef2f2; color: #991b1b; border-color: #fecaca; }
    .rxd { padding: 10px 0; border-bottom: 1px solid var(--line); } .rxd:last-child { border: 0; } .rxd ul { margin: 6px 0 0; padding-left: 18px; }
    .vt { width: 100%; border-collapse: collapse; } .vt th { text-align: left; font-size: 11.5px; text-transform: uppercase; color: var(--ink-soft); padding: 10px 14px; background: #fafbfc; border-bottom: 1px solid var(--line); }
    .vt td { padding: 8px 14px; border-bottom: 1px solid var(--line); }
    .freebeds { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(130px, 100%), 1fr)); gap: 8px; }
    .fb { all: unset; box-sizing: border-box; cursor: pointer; border: 1px solid #bfe3c6; background: #ecf7ee; border-radius: 12px; padding: 10px; display: flex; flex-direction: column; gap: 2px; }
    .fb.on { border-color: var(--brand); box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 20%, white); }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class StayPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly current = inject(CurrentPatient);
  readonly printer = inject(Printer);
  readonly sev = sev;

  readonly s = signal<Stay | null>(null);
  readonly mar = signal<Adm[]>([]);
  tab = this.auth.can('nursing:read') ? 'mar' : 'care';
  marDay = new Date();
  readonly prnLines = computed(() => (this.s()?.prescriptions ?? []).filter((p) => p.status === 'active').flatMap((p) => p.lines.filter((l) => l.isPrn)));
  careDesc = ''; careFreq = ''; actDesc = '';
  noteType = 'observation'; noteText = ''; notify2 = false;
  readonly bedMode = signal<'admit' | 'transfer' | null>(null);
  readonly freeBeds = signal<{ id: string; label: string; room: string; rate: number }[]>([]);
  bedId: string | null = null;
  readonly dischargeOpen = signal(false); dischargeType = 'home'; summary = '';
  readonly reasonFor = signal<'cancel' | null>(null);
  readonly stopFor = signal<string | null>(null);
  reason = '';
  readonly prn = signal<{ id: string; drug: string; dose: string } | null>(null); prnDose = '';

  readonly noteOpts = computed(() => { this.i18n.lang(); return ['observation', 'handover', 'incident', 'alert'].map((v) => ({ value: v, label: this.i18n.t(`hosp.noteTypes.${v}`) })); });
  readonly dischargeOpts = computed(() => { this.i18n.lang(); return ['home', 'transfer_out', 'against_medical_advice', 'deceased', 'escaped'].map((v) => ({ value: v, label: this.i18n.t(`hosp.dischargeTypes.${v}`) })); });

  constructor() { effect(() => { const id = this.id(); untracked(() => { void this.load(id); void this.loadMar(id); }); }); }
  async load(id = this.id()) {
    const s = await this.api.get<Stay>(`/hospital/stays/${id}`, undefined, { headers: { 'X-Access-Purpose': 'Hospitalisation' } });
    this.s.set(s);
    this.current.set({ id: s.patient.id, name: s.patient.name, patientNo: s.patient.patientNo });
    if (s.status === 'requested' && this.tab === 'mar') this.tab = 'notes';
  }
  async loadMar(id = this.id()) {
    if (!this.auth.can('nursing:read')) return;
    const m = await this.api.get<{ administrations: Adm[] }>(`/hospital/stays/${id}/mar`, { date: isoDay(this.marDay) }, { silent: true }).catch(() => null);
    this.mar.set(m?.administrations ?? []);
  }

  async addCare() {
    await this.api.post(`/hospital/stays/${this.id()}/care-plan`, { description: this.careDesc.trim(), frequency: this.careFreq.trim() });
    this.careDesc = ''; this.careFreq = ''; this.notify.ok(this.i18n.t('hosp.careAdded')); await this.load();
  }
  async doAct(carePlanItemId: string | undefined, description: string) {
    await this.api.post(`/hospital/stays/${this.id()}/nursing-acts`, { carePlanItemId, description: description.trim() });
    this.actDesc = ''; this.notify.ok(this.i18n.t('hosp.actDone')); await this.load();
  }
  async addNote() {
    await this.api.post(`/hospital/stays/${this.id()}/notes`, { type: this.noteType, content: this.noteText.trim(), notifyDoctor: this.notify2 });
    this.noteText = ''; this.notify2 = false; this.notify.ok(this.i18n.t('hosp.noteSaved')); await this.load();
  }
  async ack(id: string) { await this.api.patch(`/nursing/notes/${id}/acknowledge`, {}); this.notify.ok(this.i18n.t('hosp.acknowledged')); await this.load(); }

  async openBeds(mode: 'admit' | 'transfer') {
    const b = await this.api.get<BedR>('/hospital/beds');
    this.freeBeds.set(b.rooms.flatMap((r) => r.beds.filter((x) => x.status === 'available').map((x) => ({ id: x.id, label: x.label, room: r.roomNo, rate: r.dailyRate }))));
    this.bedId = null; this.reason = ''; this.bedMode.set(mode);
  }
  async doBed() {
    const mode = this.bedMode();
    if (mode === 'admit') await this.api.post(`/hospital/stays/${this.id()}/admit`, { bedId: this.bedId });
    else await this.api.post(`/hospital/stays/${this.id()}/transfer`, { bedId: this.bedId, reason: this.reason.trim() });
    this.notify.ok(this.i18n.t(mode === 'admit' ? 'hosp.admitted' : 'hosp.transferred'));
    this.bedMode.set(null); this.tab = 'mar'; await Promise.all([this.load(), this.loadMar()]);
  }
  async discharge() {
    await this.api.post(`/hospital/stays/${this.id()}/discharge`, { dischargeType: this.dischargeType, summary: this.summary.trim() });
    this.dischargeOpen.set(false); this.notify.ok(this.i18n.t('hosp.discharged')); await this.load();
  }
  async doReason() {
    const stop = this.stopFor();
    if (stop) await this.api.patch(`/nursing/care-plan/${stop}/stop`, { reason: this.reason.trim() });
    else await this.api.patch(`/hospital/stays/${this.id()}/cancel`, { reason: this.reason.trim() });
    this.notify.ok(this.i18n.t(stop ? 'hosp.careStopped' : 'common.saved'));
    this.stopFor.set(null); this.reasonFor.set(null); this.reason = ''; await this.load();
  }
  openPrn(l: { id: string; drug: string; dose: string }) { this.prnDose = l.dose; this.reason = ''; this.prn.set(l); }
  async givePrn() {
    const l = this.prn(); if (!l) return;
    await this.api.post(`/hospital/stays/${this.id()}/prn`, { prescriptionLineId: l.id, doseGiven: this.prnDose.trim() || undefined, notes: this.reason.trim() || undefined });
    this.prn.set(null); this.notify.ok(this.i18n.t('hosp.given')); await this.loadMar();
  }
}
