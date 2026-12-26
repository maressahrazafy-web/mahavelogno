import { Component, HostListener, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { ConfirmationService } from 'primeng/api';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { MultiSelect } from 'primeng/multiselect';
import { SelectButton } from 'primeng/selectbutton';
import { Textarea } from 'primeng/textarea';
import { DatePicker } from 'primeng/datepicker';
import { Checkbox } from 'primeng/checkbox';
import { Skeleton } from 'primeng/skeleton';
import { Tooltip } from 'primeng/tooltip';
import { AutoComplete, type AutoCompleteCompleteEvent } from 'primeng/autocomplete';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { CurrentPatient } from '../../core/current-patient';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { Printer, type PrintKind } from '../../shared/print';
import { BLOOD, fromIso, isoDay } from '../patients/models';
import {
  CERTAINTIES, CERT_TYPES, CONSULT_TYPES, PRIORITIES, ROUTES,
  type Consultation, type Drug, type Icd, type ImagingExam, type LabTest, type OrderRef, type RxAlert,
} from './models';

interface DraftLine {
  drug: Drug; dose: string; route: string; frequency: string; timesPerDay: number | null; durationDays: number | null;
  quantity: number; quantityTouched: boolean; instructions: string; isSubstitutable: boolean; isPrn: boolean;
}
type Notes = { reason: string; historyOfIllness: string; clinicalExam: string; observations: string; conclusion: string; followUpDate: Date | null };

/** Éditeur de consultation : observation, diagnostics CIM-10, ordonnance sécurisée, examens, certificats (CDC § 5.4). */
@Component({
  selector: 'app-consultation',
  imports: [
    FormsModule, RouterLink, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, InputNumber, Select, MultiSelect, SelectButton,
    Textarea, DatePicker, Checkbox, Skeleton, Tooltip, AutoComplete, TPipe, ...FORMAT_PIPES,
  ],
  templateUrl: './consultation.html',
  styleUrl: './consultation.scss',
})
export class ConsultationPage {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly confirm = inject(ConfirmationService);
  private readonly current = inject(CurrentPatient);
  private readonly printer = inject(Printer);
  readonly sev = sev;
  readonly blood = BLOOD;
  readonly today = new Date();

  readonly c = signal<Consultation | null>(null);
  readonly tab = signal('observation');
  readonly busy = signal(false);
  readonly editable = computed(() => !!this.c()?.canEdit && this.c()?.status === 'open');
  readonly latest = computed(() => this.c()?.vitals?.[0] ?? null);

  // ---- observation
  notes: Notes = this.emptyNotes();
  private savedNotes = '';
  readonly dirty = signal(false);

  // ---- diagnostics
  icdHits = signal<Icd[]>([]);
  icd: Icd | null = null;
  certainty = 'confirmed';
  primary = false;

  // ---- ordonnance
  drugHits = signal<Drug[]>([]);
  drugPick: Drug | null = null;
  readonly lines = signal<DraftLine[]>([]);
  readonly alerts = signal<RxAlert[]>([]);
  readonly checking = signal(false);
  rxNotes = '';
  rxValidUntil: Date | null = null;
  readonly overrideOpen = signal(false);
  overrideReason = '';
  private checkTimer?: ReturnType<typeof setTimeout>;

  // ---- examens
  readonly labTests = signal<LabTest[]>([]);
  readonly exams = signal<ImagingExam[]>([]);
  labCodes: string[] = [];
  labPriority = 'routine';
  labInfo = '';
  examCode: string | null = null;
  imgPriority = 'routine';
  imgInfo = '';

  // ---- certificats
  cert = { certificateType: 'medical', restDays: null as number | null, validFrom: new Date() as Date | null, content: '' };

  // ---- divers
  readonly vitalsOpen = signal(false);
  v: Record<string, number | string | null> = {};
  readonly cancelOpen = signal(false);
  cancelReason = '';
  addendum = '';
  readonly hospOpen = signal(false);
  hosp = { admissionType: 'scheduled', reason: '' };
  readonly admOpts = computed(() => { this.i18n.lang(); return ['scheduled', 'emergency', 'maternity'].map((v) => ({ value: v, label: this.i18n.t(`hosp.admissionTypes.${v}`) })); });

  constructor() {
    effect(() => { const id = this.id(); untracked(() => void this.load(id)); });
  }

  // ------------------------------------------------------------------ options traduites
  readonly typeOpts = computed(() => { this.i18n.lang(); return CONSULT_TYPES.map((v) => ({ value: v, label: this.i18n.t(`consult.types.${v}`) })); });
  readonly certaintyOpts = computed(() => { this.i18n.lang(); return CERTAINTIES.map((v) => ({ value: v, label: this.i18n.t(`consult.certainties.${v}`) })); });
  readonly routeOpts = computed(() => { this.i18n.lang(); return ROUTES.map((v) => ({ value: v, label: this.i18n.t(`rx.routes.${v}`) })); });
  readonly priorityOpts = computed(() => { this.i18n.lang(); return PRIORITIES.map((v) => ({ value: v, label: this.i18n.t(`orders.priorities.${v}`) })); });
  readonly certOpts = computed(() => { this.i18n.lang(); return CERT_TYPES.map((v) => ({ value: v, label: this.i18n.t(`cert.types.${v}`) })); });
  readonly labGroups = computed(() => {
    const by = new Map<string, LabTest[]>();
    for (const t of this.labTests()) by.set(t.category, [...(by.get(t.category) ?? []), t]);
    return [...by.entries()].map(([label, items]) => ({ label, items: items.map((t) => ({ label: `${t.name} (${t.code})`, value: t.code })) }));
  });
  readonly examGroups = computed(() => {
    this.i18n.lang();
    const by = new Map<string, ImagingExam[]>();
    for (const e of this.exams()) by.set(e.modality, [...(by.get(e.modality) ?? []), e]);
    return [...by.entries()].map(([m, items]) => ({ label: this.i18n.t(`imaging.modalities.${m}`), items: items.map((e) => ({ label: e.name, value: e.code })) }));
  });
  labTotal() { const s = new Set(this.labCodes); return this.labTests().filter((t) => s.has(t.code)).reduce((a, t) => a + t.price, 0); }
  examInfo() { return this.exams().find((e) => e.code === this.examCode) ?? null; }

  // ------------------------------------------------------------------ chargement
  private emptyNotes(): Notes { return { reason: '', historyOfIllness: '', clinicalExam: '', observations: '', conclusion: '', followUpDate: null }; }

  async load(id = this.id()) {
    const c = await this.api.get<Consultation>(`/consultations/${id}`, undefined, { headers: { 'X-Access-Purpose': 'Consultation' } });
    this.c.set(c);
    this.notes = {
      reason: c.reason ?? '', historyOfIllness: c.historyOfIllness ?? '', clinicalExam: c.clinicalExam ?? '',
      observations: c.observations ?? '', conclusion: c.conclusion ?? '', followUpDate: c.followUpDate ? fromIso(c.followUpDate) : null,
    };
    this.savedNotes = JSON.stringify(this.notes); this.dirty.set(false);
    this.current.set({ id: c.patient.id, name: c.patient.name, patientNo: c.patient.patientNo });
    this.hosp.reason = c.conclusion ?? c.reason ?? '';
    if (c.status === 'open' && c.canEdit && !this.labTests().length) {
      const [tests, exams] = await Promise.all([
        this.auth.can('lab:request') ? this.api.get<LabTest[]>('/lab-tests') : Promise.resolve([]),
        this.auth.can('imaging:request') ? this.api.get<ImagingExam[]>('/imaging-exams') : Promise.resolve([]),
      ]);
      this.labTests.set(tests); this.exams.set(exams);
    }
  }

  allergyText(a: { substance?: string; allergen?: string }) { return a.substance ?? a.allergen ?? ''; }
  testLabel(t: string | { code: string; name: string }) { return typeof t === 'string' ? t : t.name; }
  examLabel(o: OrderRef) { return typeof o.exam === 'string' ? o.exam : o.exam?.name ?? ''; }

  // ------------------------------------------------------------------ observation
  touch() { this.dirty.set(JSON.stringify(this.notes) !== this.savedNotes); }
  private notesBody() {
    const n = this.notes;
    return {
      reason: n.reason.trim() || undefined, historyOfIllness: n.historyOfIllness.trim() || undefined, clinicalExam: n.clinicalExam.trim() || undefined,
      observations: n.observations.trim() || undefined, conclusion: n.conclusion.trim() || undefined, followUpDate: n.followUpDate ? isoDay(n.followUpDate) : undefined,
    };
  }
  async saveNotes(quiet = false) {
    if (!this.editable()) return;
    this.busy.set(true);
    try {
      await this.api.patch(`/consultations/${this.id()}`, this.notesBody());
      this.savedNotes = JSON.stringify(this.notes); this.dirty.set(false);
      if (!quiet) this.notify.ok(this.i18n.t('consult.saved'));
    } finally { this.busy.set(false); }
  }

  @HostListener('window:keydown', ['$event'])
  onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void this.saveNotes(); }
  }
  @HostListener('window:beforeunload', ['$event'])
  onUnload(e: BeforeUnloadEvent) { if (this.dirty()) e.preventDefault(); }

  // ------------------------------------------------------------------ constantes
  async saveVitals() {
    this.busy.set(true);
    try {
      const body = Object.fromEntries(Object.entries(this.v).filter(([, x]) => x !== null && x !== undefined && x !== ''));
      await this.api.post(`/consultations/${this.id()}/vitals`, body);
      this.notify.ok(this.i18n.t('vitals.saved')); this.vitalsOpen.set(false); this.v = {};
      await this.load();
    } finally { this.busy.set(false); }
  }

  // ------------------------------------------------------------------ diagnostics
  async searchIcd(e: AutoCompleteCompleteEvent) { this.icdHits.set(await this.api.get<Icd[]>('/icd10', { q: e.query }, { silent: true }).catch(() => [])); }
  async addDiagnosis() {
    if (!this.icd) return;
    const first = !this.c()?.diagnoses.length;
    await this.api.post(`/consultations/${this.id()}/diagnoses`, { icd10Code: this.icd.code, certainty: this.certainty, isPrimary: this.primary || first });
    this.icd = null; this.primary = false; this.certainty = 'confirmed';
    await this.load();
  }
  removeDiagnosis(id: string) {
    this.confirm.confirm({
      message: this.i18n.t('common.delete') + ' ?', acceptLabel: this.i18n.t('common.yes'), rejectLabel: this.i18n.t('common.no'),
      accept: async () => { await this.api.delete(`/consultations/${this.id()}/diagnoses/${id}`); await this.load(); },
    });
  }

  // ------------------------------------------------------------------ ordonnance
  async searchDrug(e: AutoCompleteCompleteEvent) { this.drugHits.set(await this.api.get<Drug[]>('/drugs', { q: e.query }, { silent: true }).catch(() => [])); }
  addDrug(d: Drug) {
    if (this.lines().some((l) => l.drug.id === d.id)) { this.drugPick = null; return; }
    const line: DraftLine = {
      drug: d, dose: `1 ${d.unit}`, route: d.defaultRoute || 'oral', frequency: '', timesPerDay: 3, durationDays: 5,
      quantity: 15, quantityTouched: false, instructions: '', isSubstitutable: true, isPrn: false,
    };
    line.frequency = this.freqText(line);
    this.lines.update((ls) => [...ls, line]);
    setTimeout(() => { this.drugPick = null; });
    this.scheduleCheck();
  }
  freqText(l: DraftLine) { return l.timesPerDay ? `${l.dose} × ${l.timesPerDay} / j` : l.dose; }
  lineChanged(l: DraftLine, what: 'dose' | 'times' | 'duration' | 'quantity' | 'other') {
    if (what === 'quantity') l.quantityTouched = true;
    if ((what === 'times' || what === 'duration' || what === 'dose') && !l.quantityTouched) {
      const perTake = Number.parseFloat(l.dose.replace(',', '.')) || 1;
      l.quantity = Math.max(1, Math.ceil(perTake * (l.timesPerDay ?? 1) * (l.durationDays ?? 1)));
    }
    if (what === 'times' || what === 'dose') l.frequency = this.freqText(l);
    this.lines.update((ls) => [...ls]);
  }
  removeLine(i: number) { this.lines.update((ls) => ls.filter((_, k) => k !== i)); this.scheduleCheck(); }
  lineAlerts(d: Drug) { return this.alerts().filter((a) => a.drugIds.includes(d.id)); }

  private scheduleCheck() {
    clearTimeout(this.checkTimer);
    this.checkTimer = setTimeout(() => void this.check(), 350);
  }
  async check() {
    const c = this.c(); const ids = this.lines().map((l) => l.drug.id);
    if (!c || !ids.length) { this.alerts.set([]); return; }
    this.checking.set(true);
    try {
      const r = await this.api.post<{ alerts: RxAlert[] }>('/prescriptions/check', { patientId: c.patient.id, drugIds: ids }, { silent: true });
      this.alerts.set(r.alerts);
    } catch { /* le contrôle sera refait à l'enregistrement */ } finally { this.checking.set(false); }
  }

  async issue(withOverride = false) {
    if (!this.lines().length) { this.notify.warn(this.i18n.t('rx.empty')); return; }
    const body = {
      lines: this.lines().map((l) => ({
        drugId: l.drug.id, dose: l.dose.trim(), route: l.route, frequency: l.frequency.trim() || l.dose.trim(),
        timesPerDay: l.timesPerDay ?? undefined, durationDays: l.durationDays ?? undefined, quantity: l.quantity,
        instructions: l.instructions.trim() || undefined, isSubstitutable: l.isSubstitutable, isPrn: l.isPrn,
      })),
      notes: this.rxNotes.trim() || undefined, validUntil: this.rxValidUntil ? isoDay(this.rxValidUntil) : undefined,
      overrideReason: withOverride ? this.overrideReason.trim() : undefined,
    };
    this.busy.set(true);
    try {
      const r = await this.api.post<{ id: string; alerts?: RxAlert[] }>(`/consultations/${this.id()}/prescriptions`, body, { silent: true });
      this.notify.ok(this.i18n.t('rx.issued'));
      for (const a of r.alerts ?? []) if (a.level === 'warning') this.notify.warn(this.i18n.t('rx.level.warning'), a.message);
      this.lines.set([]); this.alerts.set([]); this.rxNotes = ''; this.rxValidUntil = null; this.overrideOpen.set(false); this.overrideReason = '';
      await this.load();
    } catch (e) {
      const err = e as { status?: number; error?: { code?: string; alerts?: RxAlert[]; message?: string | string[] } };
      if (err.status === 422 && err.error?.code === 'PRESCRIPTION_ALERT') {
        this.alerts.set(err.error.alerts ?? []); this.overrideOpen.set(true);
      } else {
        const m = err.error?.message; this.notify.error(this.i18n.t('common.error'), Array.isArray(m) ? m.join(' · ') : m);
      }
    } finally { this.busy.set(false); }
  }
  blocking() { return this.alerts().filter((a) => a.level === 'blocking'); }

  // ------------------------------------------------------------------ examens
  async requestLab() {
    if (!this.labCodes.length) return;
    await this.api.post(`/consultations/${this.id()}/lab-requests`, { testCodes: this.labCodes, priority: this.labPriority, clinicalInfo: this.labInfo.trim() || undefined });
    this.notify.ok(this.i18n.t('orders.requested')); this.labCodes = []; this.labPriority = 'routine'; this.labInfo = '';
    await this.load();
  }
  async requestImaging() {
    if (!this.examCode) return;
    await this.api.post(`/consultations/${this.id()}/imaging-requests`, { examCode: this.examCode, priority: this.imgPriority, clinicalInfo: this.imgInfo.trim() || undefined });
    this.notify.ok(this.i18n.t('orders.requested')); this.examCode = null; this.imgPriority = 'routine'; this.imgInfo = '';
    await this.load();
  }

  // ------------------------------------------------------------------ certificats
  async createCert() {
    const b = this.cert;
    await this.api.post(`/consultations/${this.id()}/certificates`, {
      certificateType: b.certificateType, restDays: b.certificateType === 'sick_leave' ? b.restDays ?? undefined : undefined,
      validFrom: b.validFrom ? isoDay(b.validFrom) : undefined, content: b.content.trim() || undefined,
    });
    this.notify.ok(this.i18n.t('cert.created'));
    this.cert = { certificateType: 'medical', restDays: null, validFrom: new Date(), content: '' };
    await this.load();
  }

  // ------------------------------------------------------------------ cycle de vie
  close() {
    if (!this.c()?.diagnoses.length) { this.notify.warn(this.i18n.t('consult.needDiagnosis')); this.tab.set('diagnoses'); return; }
    this.confirm.confirm({
      header: this.i18n.t('consult.close'), message: this.i18n.t('consult.closeConfirm'), icon: 'pi pi-lock',
      acceptLabel: this.i18n.t('common.confirm'), rejectLabel: this.i18n.t('common.cancel'),
      accept: async () => {
        await this.api.post(`/consultations/${this.id()}/close`, this.notesBody());
        this.dirty.set(false);
        this.notify.ok(this.i18n.t('consult.closed'));
        await this.load();
      },
    });
  }
  async doCancel() {
    await this.api.post(`/consultations/${this.id()}/cancel`, { reason: this.cancelReason.trim() });
    this.cancelOpen.set(false); this.cancelReason = ''; this.dirty.set(false);
    this.notify.ok(this.i18n.t('consult.cancelled'));
    await this.router.navigate(['/consultations']);
  }
  async addAddendum() {
    await this.api.post(`/consultations/${this.id()}/addenda`, { content: this.addendum.trim() });
    this.addendum = ''; this.notify.ok(this.i18n.t('consult.addendumSaved'));
    await this.load();
  }

  async requestStay() {
    const c = this.c(); if (!c) return;
    const s = await this.api.post<{ id: string }>('/hospital/stays', { patientId: c.patient.id, consultationId: c.id, reason: this.hosp.reason.trim(), admissionType: this.hosp.admissionType });
    this.hospOpen.set(false); this.notify.ok(this.i18n.t('hosp.requestedOk'));
    if (this.auth.can('hospital:read')) await this.router.navigate(['/hospital/stays', s.id]);
  }

  print(kind: PrintKind, id: string) { void this.printer.open(kind, id); }
}
