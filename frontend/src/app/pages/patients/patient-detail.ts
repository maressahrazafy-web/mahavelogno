import { Component, computed, inject, input, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { InputNumber } from 'primeng/inputnumber';
import { Select } from 'primeng/select';
import { Textarea } from 'primeng/textarea';
import { Skeleton } from 'primeng/skeleton';
import { TableModule } from 'primeng/table';
import { Api, apiMessage, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { BLOOD, type Patient } from './models';
import { PatientForm } from './patient-form';
import { CurrentPatient } from '../../core/current-patient';
import { ConsultationOpener } from '../consultations/opener';

interface Vitals { id: string; measuredAt: string; systolicBp: number | null; diastolicBp: number | null; heartRate: number | null; respRate: number | null; temperatureC: number | null; spo2: number | null; weightKg: number | null; heightCm: number | null; bmi: number | null; glycemiaGL: number | null; painScore: number | null }
interface Record_ {
  allergies: { id: string; allergenType: string; substance: string; reaction: string | null; severity: string }[];
  history: { id: string; type: string; icd10Code: string | null; label: string; isChronic: boolean; onsetDate: string | null }[];
  vitals: Vitals[];
  consultations: { id: string; date: string; type: string; status: string; doctor: string; reason: string | null; conclusion: string | null; diagnoses: { code: string; label: string; isPrimary: boolean }[] }[];
  activePrescriptions: { id: string; prescriptionNo: string; issuedAt: string; prescriber: string; lines: { drug: string; dose: string; frequency: string; durationDays: number; quantity: number; quantityDispensed: number }[] }[];
  labResults: { id: string; test: string; value: string; unit: string | null; refLow: number | null; refHigh: number | null; refText: string | null; flag: string | null; validatedAt: string }[];
  imagingReports: { id: string; exam: string; date: string; conclusion: string; radiologist: string }[];
  currentStay: { stayNo?: string; bed?: string; admittedAt?: string } | null;
}
interface Consents { current: { consentType: string; status: string; since: string | null }[]; history: { id: string; consentType: string; granted: boolean; active: boolean; methodLabel: string; collectedBy: string | null; collectedAt: string; revokedAt: string | null }[] }
interface Doc { id: string; category: string; fileName: string; mimeType: string; sizeBytes: number; uploadedBy?: string; createdAt: string }

@Component({
  selector: 'app-patient-detail',
  imports: [FormsModule, RouterLink, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, InputNumber, Select, Textarea, Skeleton, TableModule, TPipe, PatientForm, ...FORMAT_PIPES],
  templateUrl: './patient-detail.html',
  styleUrl: './patient-detail.scss',
})
export class PatientDetail {
  readonly id = input.required<string>();
  readonly auth = inject(AuthService);
  readonly i18n = inject(I18n);
  private readonly api = inject(Api);
  private readonly notify = inject(Notify);
  private readonly router = inject(Router);
  private readonly current = inject(CurrentPatient);
  readonly sev = sev;
  readonly blood = BLOOD;
  readonly p = signal<Patient | null>(null);
  readonly record = signal<Record_ | null>(null);
  readonly consents = signal<Consents | null>(null);
  readonly docs = signal<Doc[]>([]);
  readonly tab = signal('summary');
  readonly editOpen = signal(false);
  readonly purposeOpen = signal(false);
  readonly vitalsOpen = signal(false);
  readonly allergyOpen = signal(false);
  readonly uploadOpen = signal(false);
  readonly busy = signal(false);
  purpose = 'Consultation';
  v: Partial<Vitals> & { notes?: string } = {};
  al = { allergenType: 'drug', substance: '', reaction: '', severity: 'moderate' };
  upCategory = 'scan';
  upFile: File | null = null;

  readonly options = computed(() => {
    this.i18n.lang();
    const o = (prefix: string, keys: string[]) => keys.map((k) => ({ value: k, label: this.i18n.t(`${prefix}.${k}`) }));
    return {
      allergen: o('allergenType', ['drug', 'food', 'environment', 'other']),
      severity: o('severity', ['mild', 'moderate', 'severe', 'life_threatening']),
      doc: o('docs.cat', ['scan', 'id_document', 'insurance_card', 'consent_form', 'lab_report', 'imaging_report', 'imaging_image', 'prescription', 'certificate', 'photo', 'other']),
      purposes: ['Consultation', 'Soins infirmiers', 'Continuité des soins', 'Urgence', 'Préparation d\'un examen'].map((x) => ({ value: x, label: x })),
    };
  });
  readonly age = computed(() => this.p()?.age ?? 0);

  ngOnInit() { void this.load(); }

  async load() {
    const pt = await this.api.get<Patient>(`/patients/${this.id()}`);
    this.p.set(pt);
    this.current.set({ id: pt.id, name: `${pt.lastName} ${pt.firstName}`, patientNo: pt.patientNo });
    if (this.auth.can('patients:read')) void this.api.get<Consents>(`/patients/${this.id()}/consents`, undefined, { silent: true }).then((c) => this.consents.set(c)).catch(() => undefined);
    if (this.auth.can('documents:read')) void this.loadDocs();
  }

  async loadDocs() { this.docs.set((await this.api.get<Page<Doc>>('/documents', { patientId: this.id(), pageSize: 50 }, { silent: true })).data); }

  async openRecord() {
    this.purposeOpen.set(false);
    this.record.set(await this.api.get<Record_>(`/patients/${this.id()}/medical-record`, undefined, { headers: { 'X-Access-Purpose': this.purpose } }));
    this.tab.set('record');
  }

  onTab(v: string | number | undefined) {
    const t = String(v);
    if ((t === 'record' || t === 'vitals') && !this.record()) { this.purposeOpen.set(true); return; }
    this.tab.set(t);
  }

  async saveVitals() {
    this.busy.set(true);
    try {
      const body = Object.fromEntries(Object.entries(this.v).filter(([, x]) => x !== null && x !== undefined && x !== ''));
      await this.api.post(`/patients/${this.id()}/vitals`, body);
      this.notify.ok(this.i18n.t('vitals.saved')); this.vitalsOpen.set(false); this.v = {};
      await this.openRecord(); this.tab.set('vitals');
    } finally { this.busy.set(false); }
  }

  async saveAllergy() {
    this.busy.set(true);
    try {
      await this.api.post(`/patients/${this.id()}/allergies`, { ...this.al, reaction: this.al.reaction || undefined });
      this.allergyOpen.set(false); this.al = { allergenType: 'drug', substance: '', reaction: '', severity: 'moderate' };
      await this.openRecord();
    } finally { this.busy.set(false); }
  }

  async consent(type: string, granted: boolean) {
    const c = await this.api.post<Consents>(`/patients/${this.id()}/consents`, { consentType: type, granted, method: 'verbal' });
    this.consents.set(c); this.notify.ok(this.i18n.t('common.saved'));
  }

  async revoke(id: string) {
    this.consents.set(await this.api.post<Consents>(`/patients/${this.id()}/consents/${id}/revoke`, {}));
  }

  pick(e: Event) { this.upFile = (e.target as HTMLInputElement).files?.[0] ?? null; }

  async upload() {
    if (!this.upFile) return;
    this.busy.set(true);
    const fd = new FormData();
    fd.append('file', this.upFile); fd.append('category', this.upCategory); fd.append('patientId', this.id());
    try {
      await this.api.post('/documents', fd, { silent: true });
      this.notify.ok(this.i18n.t('docs.uploaded')); this.uploadOpen.set(false); this.upFile = null; await this.loadDocs();
    } catch (e) { this.notify.error(apiMessage(e)); }
    finally { this.busy.set(false); }
  }

  async openDoc(d: Doc) {
    const f = await this.api.file(`/documents/${d.id}/download`, undefined, { 'X-Access-Purpose': 'Consultation du dossier' });
    const url = URL.createObjectURL(f.blob);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  edited() { this.editOpen.set(false); this.notify.ok(this.i18n.t('patient.updated')); void this.load(); }
  private readonly opener = inject(ConsultationOpener);
  consult() { void this.opener.open(this.id()); }
  book() { void this.router.navigate(['/appointments'], { queryParams: { book: 1, patientId: this.id() } }); }
  ticket() { void this.router.navigate(['/queue'], { queryParams: { walkin: 1, patientId: this.id() } }); }
  size(b: number) { return b > 1_048_576 ? `${(b / 1_048_576).toFixed(1)} Mo` : `${Math.max(1, Math.round(b / 1024))} Ko`; }
  sexLabel(s: string) { return this.i18n.t(s === 'F' ? 'common.female' : s === 'M' ? 'common.male' : 'common.other'); }
}
