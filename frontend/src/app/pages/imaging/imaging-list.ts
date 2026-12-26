import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';
import { isoDay } from '../patients/models';

export const MODALITIES = ['xray', 'ultrasound', 'ct', 'mri', 'mammography', 'ecg', 'endoscopy', 'other'] as const;
export const MODALITY_ICON: Record<string, string> = {
  xray: 'pi-image', ultrasound: 'pi-wave-pulse', ct: 'pi-circle', mri: 'pi-bullseye', mammography: 'pi-image', ecg: 'pi-heart', endoscopy: 'pi-eye', other: 'pi-images',
};
interface ImgRow {
  id: string; requestNo: string; requestedAt: string; scheduledAt: string | null; performedAt: string | null; priority: string; status: string;
  exam: { code: string; name: string; modality: string; modalityLabel: string }; patient: { id: string; patientNo: string; name: string; age: number; sex: string };
  prescriber: string; conclusion: string | null;
}
type St = 'requested' | 'scheduled' | 'performed' | 'reported' | 'all';

/** Imagerie : demandes à planifier, examens du jour, comptes rendus à rédiger (CDC § 5.6). */
@Component({
  selector: 'app-imaging-list',
  imports: [FormsModule, Button, Tag, Select, DatePicker, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'imaging.title' | t }}</h1><div class="sub">{{ today | d }}</div></div>
      <div class="toolbar">
        <p-select [options]="modalityOpts()" [(ngModel)]="modality" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'imaging.allModalities' | t" (onChange)="refresh()" />
        <p-datepicker [(ngModel)]="day" dateFormat="dd/mm/yy" [showIcon]="true" [showButtonBar]="true" (onSelect)="refresh()" (onClearClick)="refresh()" [placeholder]="'imaging.scheduledAt' | t" />
        <p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="refresh(); counts()" />
      </div>
    </div>

    <div class="stages">
      @for (s of tabs; track s.key) {
        <button type="button" class="stage card" [class.active]="status() === s.key" (click)="pick(s.key)">
          <span class="icon-bubble {{ s.tone }}"><i class="pi {{ s.icon }}"></i></span>
          <span class="lbl">{{ (s.key === 'all' ? 'lab.stages.all' : 'imaging.status.' + s.key) | t }}</span>
          <span class="val">{{ s.key === 'all' ? '' : (count()[s.key] ?? '·') }}</span>
        </button>
      }
    </div>

    <div class="card flush">
      <p-table [value]="rows()" [lazy]="true" (onLazyLoad)="load($event)" [paginator]="true" [rows]="20" [totalRecords]="total()" [loading]="loading()"
               [first]="first()" [rowHover]="true" dataKey="id" [rowsPerPageOptions]="[20, 50]">
        <ng-template #header><tr>
          <th>{{ 'lab.requestNo' | t }}</th><th>{{ 'imaging.exam' | t }}</th><th>{{ 'patient.title' | t }}</th><th>{{ 'orders.priority' | t }}</th>
          <th>{{ 'lab.requested' | t }}</th><th>{{ 'imaging.scheduledAt' | t }}</th><th>{{ 'common.status' | t }}</th>
        </tr></ng-template>
        <ng-template #body let-r>
          <tr class="clickable" (click)="open(r)">
            <td class="mono nowrap"><b>{{ r.requestNo }}</b></td>
            <td><div class="exam"><span class="icon-bubble sm teal"><i class="pi {{ icon(r.exam.modality) }}"></i></span>
              <div><b>{{ r.exam.name }}</b><div class="small muted">{{ 'imaging.modalities.' + r.exam.modality | t }}</div></div></div></td>
            <td><b>{{ r.patient.name }}</b><div class="small muted">{{ r.patient.patientNo }} · {{ r.patient.age }} {{ 'common.years' | t }}</div></td>
            <td><p-tag [severity]="sev(r.priority)" [value]="'orders.priorities.' + r.priority | t" /></td>
            <td class="nowrap">{{ r.requestedAt | d }}<div class="small muted">{{ r.prescriber }}</div></td>
            <td class="nowrap">@if (r.scheduledAt) { {{ r.scheduledAt | d: true }} } @else { <span class="muted">—</span> }</td>
            <td><p-tag [severity]="sev(r.status)" [value]="'imaging.status.' + r.status | t" /></td>
          </tr>
        </ng-template>
        <ng-template #emptymessage><tr><td colspan="7"><div class="empty"><i class="pi pi-check-circle"></i>{{ 'common.noResult' | t }}</div></td></tr></ng-template>
      </p-table>
    </div>
  </div>`,
  styles: [`
    .stages { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
    @media (max-width: 900px) { .stages { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
    .stage { all: unset; box-sizing: border-box; cursor: pointer; display: flex; align-items: center; gap: 10px; padding: 14px 16px; background: #fff; border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow); }
    .stage:hover { border-color: color-mix(in srgb, var(--brand) 40%, white); }
    .stage.active { border-color: var(--brand); box-shadow: 0 0 0 3px color-mix(in srgb, var(--brand) 18%, white); }
    .stage:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
    .stage .lbl { font-weight: 600; font-size: 13.5px; flex: 1; }
    .stage .val { font-size: 1.4rem; font-weight: 700; color: var(--navy); }
    .exam { display: flex; gap: 10px; align-items: center; }
    .icon-bubble.sm { width: 30px; height: 30px; font-size: .9rem; flex: none; }
    .nowrap { white-space: nowrap; }
  `],
})
export class ImagingList implements OnInit, OnDestroy {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  readonly sev = sev;
  readonly today = new Date();
  readonly tabs: { key: St; icon: string; tone: string }[] = [
    { key: 'requested', icon: 'pi-calendar-plus', tone: '' }, { key: 'scheduled', icon: 'pi-calendar', tone: 'teal' },
    { key: 'performed', icon: 'pi-pencil', tone: 'amber' }, { key: 'reported', icon: 'pi-check-circle', tone: '' }, { key: 'all', icon: 'pi-list', tone: '' },
  ];

  readonly status = signal<St>('requested');
  modality: string | null = null;
  day: Date | null = null;
  readonly rows = signal<ImgRow[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly first = signal(0);
  readonly count = signal<Partial<Record<St, number>>>({});
  private last: TableLazyLoadEvent = { first: 0, rows: 20 };
  private timer?: ReturnType<typeof setInterval>;

  readonly modalityOpts = computed(() => { this.i18n.lang(); return MODALITIES.map((m) => ({ value: m, label: this.i18n.t(`imaging.modalities.${m}`) })); });
  icon(m: string) { return MODALITY_ICON[m] ?? 'pi-image'; }

  ngOnInit() {
    const saved = sessionStorage.getItem('mhv.imgStatus') as St | null;
    this.status.set(saved ?? (this.auth.can('imaging:report') && !this.auth.can('imaging:perform') ? 'performed' : 'requested'));
    void this.counts();
    this.timer = setInterval(() => { void this.counts(); void this.load(this.last, true); }, 30_000);
  }
  ngOnDestroy() { clearInterval(this.timer); }

  pick(s: St) { this.status.set(s); sessionStorage.setItem('mhv.imgStatus', s); this.refresh(); }
  refresh() { this.first.set(0); void this.load({ ...this.last, first: 0 }); }
  open(r: ImgRow) { void this.router.navigate(['/imaging', r.id]); }

  async counts() {
    const out: Partial<Record<St, number>> = {};
    await Promise.all((['requested', 'scheduled', 'performed', 'reported'] as St[]).map(async (s) => {
      const p = await this.api.get<Page<ImgRow>>('/imaging/requests', { status: s, pageSize: 1 }, { silent: true }).catch(() => null);
      if (p) out[s] = p.meta.total;
    }));
    this.count.set(out);
  }

  async load(e: TableLazyLoadEvent, silent = false) {
    this.last = e;
    const pageSize = e.rows ?? 20;
    if (!silent) this.loading.set(true);
    try {
      const st = this.status();
      const p = await this.api.get<Page<ImgRow>>('/imaging/requests', {
        page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, status: st === 'all' ? undefined : st,
        modality: this.modality, scheduledOn: this.day ? isoDay(this.day) : undefined,
      }, { silent });
      this.rows.set(p.data); this.total.set(p.meta.total);
    } finally { this.loading.set(false); }
  }
}
