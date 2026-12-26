import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { ConfirmationService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Textarea } from 'primeng/textarea';
import { DatePicker } from 'primeng/datepicker';
import { Checkbox } from 'primeng/checkbox';
import { Skeleton } from 'primeng/skeleton';
import { Tooltip } from 'primeng/tooltip';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer } from '../../shared/print';
import { isoDay } from '../patients/models';
import { MODALITY_ICON } from './imaging-list';

interface Report { id: string; isFinal: boolean; statusLabel: string; technique: string | null; findings: string; conclusion: string; reportedBy: string | null; reportedAt: string | null; finalizedAt: string | null; dicomStudyUid: string | null }
interface ImgRequest {
  id: string; requestNo: string; status: string; statusLabel: string; priority: string; requestedAt: string; clinicalInfo: string | null; consultationId: string | null;
  price: number; cancelledReason: string | null;
  exam: { code: string; name: string; modality: string; modalityLabel: string; bodyPart: string | null; durationMinutes: number; preparation: string | null };
  patient: { id: string; patientNo: string; name: string; age: number; sex: string }; prescriber: { id: string; name: string };
  scheduledAt: string | null; performedAt: string | null; performedBy: string | null; report: Report | null; reportInProgress: boolean;
}

/** Demande d'imagerie : planification (SMS au patient), réalisation, compte rendu signé. */
@Component({
  selector: 'app-imaging-request',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputText, Textarea, DatePicker, Checkbox, Skeleton, Tooltip, TPipe, ...FORMAT_PIPES],
  template: `
  @if (r(); as r) {
  <div class="page">
    <a [routerLink]="auth.can('imaging:perform', 'imaging:report') ? '/imaging' : '/consultations'" class="back"><i class="pi pi-arrow-left"></i> {{ 'imaging.title' | t }}</a>

    <div class="card head">
      <span class="icon-bubble lg teal"><i class="pi {{ icon(r.exam.modality) }}"></i></span>
      <div class="id">
        <div class="row wrap"><h1>{{ r.exam.name }}</h1>
          <p-tag [severity]="sev(r.status)" [value]="'imaging.status.' + r.status | t" />
          @if (r.priority !== 'routine') { <p-tag [severity]="sev(r.priority)" [value]="'orders.priorities.' + r.priority | t" /> }
        </div>
        <div class="meta">
          <span class="mono">{{ r.requestNo }}</span>
          @if (auth.can('patients:read')) { <a [routerLink]="['/patients', r.patient.id]"><b>{{ r.patient.name }}</b></a> } @else { <b>{{ r.patient.name }}</b> }
          <span class="mono">{{ r.patient.patientNo }}</span>
          <span>{{ r.patient.age }} {{ 'common.years' | t }} · {{ (r.patient.sex === 'F' ? 'common.female' : 'common.male') | t }}</span>
          <span><i class="pi pi-user-edit"></i> {{ r.prescriber.name }}</span>
        </div>
      </div>
      <div class="acts">
        @if (r.status === 'reported') { <p-button [label]="'print.print' | t" icon="pi pi-print" severity="secondary" [outlined]="true" (onClick)="print()" /> }
        @if (r.status === 'requested' || r.status === 'scheduled') {
          <p-button icon="pi pi-times" severity="secondary" [text]="true" [pTooltip]="'imaging.cancelRequest' | t" tooltipPosition="bottom" (onClick)="cancelOpen.set(true)" />
        }
      </div>
    </div>

    <div class="layout">
      <div class="stack">
        @if (r.status === 'requested' || r.status === 'scheduled') {
          @if (auth.can('imaging:perform')) {
            <div class="card">
              <div class="card-title"><h3><i class="pi pi-calendar"></i> {{ 'imaging.schedule' | t }}</h3></div>
              <div class="form-grid">
                <div class="field"><label>{{ 'common.date' | t }}</label><p-datepicker [(ngModel)]="sDate" dateFormat="dd/mm/yy" [showIcon]="true" [minDate]="today" appendTo="body" /></div>
                <div class="field"><label>{{ 'common.time' | t }}</label><p-datepicker [(ngModel)]="sTime" [timeOnly]="true" hourFormat="24" [stepMinute]="5" [showIcon]="true" iconDisplay="input" appendTo="body" /></div>
                <div class="field full"><label class="chk"><p-checkbox [(ngModel)]="sSms" [binary]="true" /> {{ 'imaging.sendSms' | t }}</label></div>
              </div>
              <div class="row end">
                @if (r.status === 'scheduled') { <p-button [label]="'imaging.perform' | t" icon="pi pi-check" severity="secondary" [outlined]="true" (onClick)="perform()" [loading]="busy()" /> }
                <p-button [label]="'imaging.schedule' | t" icon="pi pi-calendar-plus" (onClick)="schedule()" [disabled]="!sDate || !sTime" [loading]="busy()" />
              </div>
            </div>
          }
        }

        @if (r.status === 'performed' || r.status === 'reported' || r.report) {
          <div class="card">
            <div class="card-title"><h3><i class="pi pi-file-edit"></i> {{ 'imaging.report' | t }}</h3>
              @if (r.report) { <p-tag [severity]="r.report.isFinal ? 'success' : 'warn'" [value]="(r.report.isFinal ? 'imaging.final' : 'imaging.draft') | t" /> }</div>
            @if (canWrite()) {
              <div class="form-grid">
                <div class="field full"><label for="f-tech">{{ 'imaging.technique' | t }}</label><textarea id="f-tech" pTextarea [(ngModel)]="rep.technique" rows="2" [autoResize]="true"></textarea></div>
                <div class="field full"><label for="f-find">{{ 'imaging.findings' | t }} <span class="req">*</span></label><textarea id="f-find" pTextarea [(ngModel)]="rep.findings" rows="7" [autoResize]="true"></textarea></div>
                <div class="field full"><label for="f-conc">{{ 'imaging.conclusion' | t }} <span class="req">*</span></label><textarea id="f-conc" pTextarea [(ngModel)]="rep.conclusion" rows="3" [autoResize]="true"></textarea></div>
                <div class="field full"><label for="f-dicom">{{ 'imaging.dicom' | t }}</label><input id="f-dicom" pInputText class="mono" [(ngModel)]="rep.dicomStudyUid" /></div>
              </div>
              <div class="row end">
                <p-button [label]="'imaging.saveDraft' | t" icon="pi pi-save" severity="secondary" [outlined]="true" (onClick)="saveReport(false)" [disabled]="!valid()" [loading]="busy()" />
                <p-button [label]="'imaging.finalize' | t" icon="pi pi-verified" (onClick)="finalize()" [disabled]="!valid()" [loading]="busy()" />
              </div>
            } @else if (r.report) {
              @if (r.report.technique) { <div class="section-label">{{ 'imaging.technique' | t }}</div><p class="pre">{{ r.report.technique }}</p> }
              <div class="section-label">{{ 'imaging.findings' | t }}</div><p class="pre">{{ r.report.findings }}</p>
              <div class="section-label">{{ 'imaging.conclusion' | t }}</div><p class="pre conclusion">{{ r.report.conclusion }}</p>
              <div class="small muted">{{ 'imaging.reportedBy' | t }} {{ r.report.reportedBy }} · {{ (r.report.finalizedAt ?? r.report.reportedAt) | d: true }}</div>
            } @else { <div class="muted">—</div> }
          </div>
        }
        @if (r.status === 'cancelled') { <div class="alert-strip danger"><i class="pi pi-ban"></i>{{ r.cancelledReason }}</div> }
      </div>

      <aside class="card side">
        <dl class="dl one">
          <dt>{{ 'imaging.modality' | t }}</dt><dd>{{ 'imaging.modalities.' + r.exam.modality | t }}</dd>
          @if (r.exam.bodyPart) { <dt>{{ 'imaging.bodyPart' | t }}</dt><dd>{{ r.exam.bodyPart }}</dd> }
          <dt>{{ 'lab.requested' | t }}</dt><dd>{{ r.requestedAt | d: true }}</dd>
          <dt>{{ 'imaging.scheduledAt' | t }}</dt><dd>{{ r.scheduledAt ? (r.scheduledAt | d: true) : '—' }}</dd>
          <dt>{{ 'imaging.performedAt' | t }}</dt><dd>{{ r.performedAt ? (r.performedAt | d: true) : '—' }}</dd>
          <dt>{{ 'common.total' | t }}</dt><dd>{{ r.price | ar }}</dd>
          @if (r.clinicalInfo) { <dt>{{ 'orders.clinicalInfo' | t }}</dt><dd>{{ r.clinicalInfo }}</dd> }
          @if (r.exam.preparation) { <dt>{{ 'imaging.preparation' | t }}</dt><dd>{{ r.exam.preparation }}</dd> }
        </dl>
      </aside>
    </div>
  </div>

  <p-dialog [(visible)]="cancelOpen" [modal]="true" [header]="'imaging.cancelRequest' | t" [style]="{ width: 'min(460px, 96vw)' }">
    <div class="field"><label for="f-ic">{{ 'consult.cancelReason' | t }}</label><textarea id="f-ic" pTextarea [(ngModel)]="cancelReason" rows="3"></textarea></div>
    <ng-template #footer><p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="cancelOpen.set(false)" /><p-button [label]="'common.confirm' | t" severity="danger" [disabled]="cancelReason.trim().length < 3" (onClick)="doCancel()" /></ng-template>
  </p-dialog>
  } @else {
    <div class="page"><p-skeleton height="110px" styleClass="mb-3" /><p-skeleton height="380px" /></div>
  }`,
  styles: [`
    .head { display: flex; gap: 18px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .head .id { flex: 1; min-width: 260px; }
    .head h1 { font-size: 1.4rem; }
    .head .meta { display: flex; gap: 14px; flex-wrap: wrap; color: var(--ink-soft); margin-top: 6px; align-items: center; }
    .head .meta a { color: var(--ink); text-decoration: none; }
    .icon-bubble.lg { width: 52px; height: 52px; font-size: 1.3rem; }
    .acts { display: flex; gap: 8px; }
    .layout { display: grid; grid-template-columns: minmax(0, 1fr) 300px; gap: 18px; align-items: start; }
    @media (max-width: 1100px) { .layout { grid-template-columns: minmax(0, 1fr); } }
    .dl.one { grid-template-columns: 1fr; gap: 2px 0; }
    .dl.one dd { margin-bottom: 10px; }
    .conclusion { font-weight: 600; color: var(--navy); }
    p { margin: 4px 0 14px; }
  `],
})
export class ImagingRequestPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly confirm = inject(ConfirmationService);
  private readonly printer = inject(Printer);
  readonly sev = sev;
  readonly today = new Date();

  readonly r = signal<ImgRequest | null>(null);
  readonly busy = signal(false);
  sDate: Date | null = null;
  sTime: Date | null = null;
  sSms = true;
  rep = { technique: '', findings: '', conclusion: '', dicomStudyUid: '' };
  readonly cancelOpen = signal(false);
  cancelReason = '';

  readonly canWrite = computed(() => {
    const r = this.r();
    return !!r && this.auth.can('imaging:report') && (r.status === 'performed' || (r.status === 'reported' && !r.report?.isFinal));
  });

  constructor() { effect(() => { const id = this.id(); untracked(() => void this.load(id)); }); }
  icon(m: string) { return MODALITY_ICON[m] ?? 'pi-image'; }
  valid() { return this.rep.findings.trim().length > 0 && this.rep.conclusion.trim().length > 0; }

  async load(id = this.id()) {
    const r = await this.api.get<ImgRequest>(`/imaging/requests/${id}`);
    this.r.set(r);
    const at = r.scheduledAt ? new Date(r.scheduledAt) : null;
    this.sDate = at ?? new Date();
    this.sTime = at ?? (() => { const d = new Date(); d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0); return d; })();
    const rp = r.report;
    this.rep = { technique: rp?.technique ?? '', findings: rp?.findings ?? '', conclusion: rp?.conclusion ?? '', dicomStudyUid: rp?.dicomStudyUid ?? '' };
  }

  async schedule() {
    if (!this.sDate || !this.sTime) return;
    const time = `${String(this.sTime.getHours()).padStart(2, '0')}:${String(this.sTime.getMinutes()).padStart(2, '0')}`;
    this.busy.set(true);
    try {
      await this.api.patch(`/imaging/requests/${this.id()}/schedule`, { date: isoDay(this.sDate), time, sendSms: this.sSms });
      this.notify.ok(this.i18n.t('imaging.scheduled')); await this.load();
    } finally { this.busy.set(false); }
  }
  async perform() {
    this.busy.set(true);
    try { await this.api.patch(`/imaging/requests/${this.id()}/perform`, {}); this.notify.ok(this.i18n.t('imaging.performed')); await this.load(); }
    finally { this.busy.set(false); }
  }
  async saveReport(final: boolean) {
    this.busy.set(true);
    try {
      await this.api.put(`/imaging/requests/${this.id()}/report`, {
        technique: this.rep.technique.trim() || undefined, findings: this.rep.findings.trim(), conclusion: this.rep.conclusion.trim(),
        dicomStudyUid: this.rep.dicomStudyUid.trim() || undefined, final,
      });
      this.notify.ok(this.i18n.t(final ? 'imaging.finalized' : 'imaging.draftSaved')); await this.load();
    } finally { this.busy.set(false); }
  }
  finalize() {
    this.confirm.confirm({
      header: this.i18n.t('imaging.finalize'), message: this.i18n.t('imaging.finalizeConfirm'), icon: 'pi pi-verified',
      acceptLabel: this.i18n.t('common.confirm'), rejectLabel: this.i18n.t('common.cancel'), accept: () => void this.saveReport(true),
    });
  }
  async doCancel() {
    await this.api.patch(`/imaging/requests/${this.id()}/cancel`, { reason: this.cancelReason.trim() });
    this.cancelOpen.set(false); this.notify.ok(this.i18n.t('imaging.cancelled')); await this.load();
  }
  print() { void this.printer.open('imaging-report', this.id()); }
}
