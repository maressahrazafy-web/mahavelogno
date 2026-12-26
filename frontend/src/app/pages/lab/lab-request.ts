import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ConfirmationService } from 'primeng/api';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { Checkbox } from 'primeng/checkbox';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { Tooltip } from 'primeng/tooltip';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer } from '../../shared/print';

interface Result {
  id: string; value: string | number | null; unit: string | null; flag: string | null; flagLabel: string | null; isCritical: boolean; reference: string | null;
  status: string; statusLabel: string; comment: string | null; enteredBy: string | null; enteredAt: string | null; validatedBy: string | null; validatedAt: string | null;
}
interface Row { testId: string; code: string; name: string; unit: string | null; kind: string; allowedValues: string[] | null; reference: string | null; result: Result | null; pending: boolean; history: Result[] }
interface Item { id: string; code: string; name: string; status: string; statusLabel: string; price: number; specimenType: string; isPanel: boolean; results: Row[] }
interface Sample { id: string; barcode: string; specimenType: string; specimen: string; status: string; statusLabel: string; collectedAt: string | null; collectedBy: string | null; receivedAt: string | null; receivedBy: string | null; rejectionReason: string | null }
interface LabRequest {
  id: string; requestNo: string; status: string; statusLabel: string; priority: string; requestedAt: string; completedAt: string | null; clinicalInfo: string | null;
  cancelledReason: string | null; consultationId: string | null; prescriber: { id: string; name: string };
  patient: { id: string; patientNo: string; name: string; age: number; sex: string }; samples: Sample[]; items: Item[];
  summary: { expected: number; entered: number; validated: number; critical: number; total: number };
}
interface Draft { value: string; comment: string; abnormal: boolean }

/** Demande d'analyses : prélèvement, réception, saisie, validation biologique, correction tracée. */
@Component({
  selector: 'app-lab-request',
  imports: [FormsModule, RouterLink, Button, Tag, Dialog, InputText, Select, Checkbox, Textarea, Skeleton, Tooltip, TPipe, ...FORMAT_PIPES],
  templateUrl: './lab-request.html',
  styleUrl: './lab-request.scss',
})
export class LabRequestPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly confirm = inject(ConfirmationService);
  private readonly printer = inject(Printer);
  readonly sev = sev;

  readonly r = signal<LabRequest | null>(null);
  readonly busy = signal(false);
  drafts: Record<string, Draft> = {};
  selected: Record<string, boolean> = {};

  readonly canCollect = computed(() => this.auth.can('lab:collect'));
  readonly canEnter = computed(() => this.auth.can('lab:enter_results'));
  readonly canValidate = computed(() => this.auth.can('lab:validate'));
  readonly active = computed(() => !!this.r() && !['cancelled', 'validated'].includes(this.r()!.status));
  readonly hasReceived = computed(() => this.r()?.samples.some((s) => s.status === 'received') ?? false);
  readonly missingSpecimens = computed(() => {
    const r = this.r(); if (!r) return [];
    const have = new Set(r.samples.filter((s) => s.status !== 'rejected').map((s) => s.specimenType));
    return [...new Set(r.items.filter((i) => i.status !== 'cancelled').map((i) => i.specimenType))].filter((s) => !have.has(s));
  });
  readonly toValidate = computed(() => this.r()?.items.flatMap((i) => i.results).filter((x) => x.result?.status === 'entered') ?? []);
  readonly anyValidated = computed(() => (this.r()?.summary.validated ?? 0) > 0);

  // dialogues
  readonly rejectFor = signal<Sample | null>(null);
  rejectReason = '';
  readonly correctFor = signal<Row | null>(null);
  correctValue = '';
  correctReason = '';
  readonly cancelOpen = signal(false);
  cancelReason = '';

  constructor() { effect(() => { const id = this.id(); untracked(() => void this.load(id)); }); }

  async load(id = this.id()) {
    const r = await this.api.get<LabRequest>(`/lab/requests/${id}`, undefined, { headers: { 'X-Access-Purpose': 'Laboratoire' } });
    this.r.set(r);
    const d: Record<string, Draft> = {};
    const sel: Record<string, boolean> = {};
    for (const it of r.items) for (const row of it.results) {
      const res = row.result;
      d[row.code] = { value: res && res.status === 'entered' ? String(res.value ?? '') : '', comment: res?.status === 'entered' ? res.comment ?? '' : '', abnormal: res?.flag === 'abnormal' };
      if (res?.status === 'entered') sel[res.id] = true;
    }
    this.drafts = d; this.selected = sel;
  }

  editable(row: Row) { return this.canEnter() && this.active() && this.hasReceived() && (!row.result || row.result.status === 'entered'); }
  choiceOpts(row: Row) { return (row.allowedValues ?? []).map((v) => ({ label: v, value: v })); }
  flagClass(res: Result | null) { return !res?.flag || res.flag === 'normal' ? '' : res.isCritical ? 'crit' : 'abn'; }
  flagText(res: Result) { return res.flag ? this.i18n.t(`lab.flags.${res.flag}`) : ''; }

  // ---- prélèvements
  async collect() {
    this.busy.set(true);
    try { await this.api.post(`/lab/requests/${this.id()}/samples`, { specimenTypes: this.missingSpecimens() }); this.notify.ok(this.i18n.t('lab.collected')); await this.load(); }
    finally { this.busy.set(false); }
  }
  async receive(s: Sample) { await this.api.patch(`/lab/samples/${s.id}/receive`); this.notify.ok(this.i18n.t('lab.received')); await this.load(); }
  async doReject() {
    const s = this.rejectFor(); if (!s) return;
    await this.api.patch(`/lab/samples/${s.id}/reject`, { reason: this.rejectReason.trim() });
    this.rejectFor.set(null); this.rejectReason = ''; await this.load();
  }

  // ---- résultats
  async saveResults() {
    const r = this.r(); if (!r) return;
    const results = r.items.flatMap((i) => i.results).filter((row) => this.editable(row)).flatMap((row) => {
      const d = this.drafts[row.code]; const v = d?.value?.toString().trim();
      if (!v) return [];
      const value = row.kind === 'numeric' ? Number(v.replace(',', '.')) : v;
      if (row.kind === 'numeric' && Number.isNaN(value)) return [];
      return [{ testCode: row.code, value, comment: d.comment.trim() || undefined, abnormal: row.kind !== 'numeric' ? d.abnormal || undefined : undefined }];
    });
    if (!results.length) { this.notify.warn(this.i18n.t('lab.nothingToSave')); return; }
    this.busy.set(true);
    try {
      const out = await this.api.post<{ critical?: number; criticalResults?: number }>(`/lab/requests/${this.id()}/results`, { results });
      this.notify.ok(this.i18n.t('lab.resultsSaved'));
      if ((out?.critical ?? out?.criticalResults ?? 0) > 0) this.notify.warn(this.i18n.t('lab.critical'));
      await this.load();
    } finally { this.busy.set(false); }
  }
  async validate() {
    const ids = Object.entries(this.selected).filter(([, v]) => v).map(([k]) => k);
    if (!ids.length) return;
    this.busy.set(true);
    try { await this.api.post(`/lab/requests/${this.id()}/validate`, { resultIds: ids }); this.notify.ok(this.i18n.t('lab.validated')); await this.load(); }
    finally { this.busy.set(false); }
  }
  openCorrect(row: Row) { this.correctFor.set(row); this.correctValue = String(row.result?.value ?? ''); this.correctReason = ''; }
  async doCorrect() {
    const row = this.correctFor(); if (!row?.result) return;
    const v = this.correctValue.trim();
    const value = row.kind === 'numeric' ? Number(v.replace(',', '.')) : v;
    await this.api.post(`/lab/results/${row.result.id}/correct`, { value, reason: this.correctReason.trim() });
    this.correctFor.set(null); this.notify.ok(this.i18n.t('lab.corrected')); await this.load();
  }
  async doCancel() {
    await this.api.patch(`/lab/requests/${this.id()}/cancel`, { reason: this.cancelReason.trim() });
    this.cancelOpen.set(false); this.notify.ok(this.i18n.t('lab.cancelled')); await this.load();
  }
  print() { void this.printer.open('lab-results', this.id()); }
  back() { void this.router.navigate(['/lab']); }
}
