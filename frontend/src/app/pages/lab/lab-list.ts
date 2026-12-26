import { Component, OnDestroy, OnInit, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Select } from 'primeng/select';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES } from '../../core/format';
import { sev } from '../../shared/status';

export interface LabRow {
  id: string; requestNo: string; requestedAt: string; completedAt: string | null; priority: string; status: string; statusLabel: string;
  patient: { id: string; patientNo: string; name: string; age: number; sex: string }; prescriber: string; tests: string[];
  samples: { status: string }[]; resultsToValidate: number; criticalResults: number; waitingMinutes: number; dueAt: string | null; overdue: boolean;
}
type Stage = 'to_collect' | 'to_receive' | 'to_enter' | 'to_validate' | 'all';

/** Paillasse du laboratoire : demandes à prélever, réceptionner, saisir, valider (CDC § 5.5). */
@Component({
  selector: 'app-lab-list',
  imports: [FormsModule, Button, Tag, Select, TableModule, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'lab.title' | t }}</h1><div class="sub">{{ today | d }}</div></div>
      <div class="toolbar">
        <p-select [options]="priorityOpts()" [(ngModel)]="priority" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'orders.priority' | t" (onChange)="refresh()" />
        <p-button icon="pi pi-refresh" severity="secondary" [outlined]="true" (onClick)="refresh(); counts()" />
      </div>
    </div>

    <div class="stages">
      @for (s of stages(); track s.key) {
        <button type="button" class="stage card" [class.active]="stage() === s.key" (click)="pick(s.key)">
          <span class="icon-bubble {{ s.tone }}"><i class="pi {{ s.icon }}"></i></span>
          <span class="lbl">{{ 'lab.stages.' + s.key | t }}</span>
          <span class="val">{{ s.key === 'all' ? '' : (count()[s.key] ?? '·') }}</span>
        </button>
      }
    </div>

    <div class="card flush">
      <p-table [value]="rows()" [lazy]="true" (onLazyLoad)="load($event)" [paginator]="true" [rows]="20" [totalRecords]="total()" [loading]="loading()"
               [first]="first()" [rowHover]="true" dataKey="id" [rowsPerPageOptions]="[20, 50]">
        <ng-template #header><tr>
          <th>{{ 'lab.requestNo' | t }}</th><th>{{ 'patient.title' | t }}</th><th>{{ 'lab.tests' | t }}</th><th>{{ 'orders.priority' | t }}</th>
          <th>{{ 'lab.requested' | t }}</th><th>{{ 'lab.due' | t }}</th><th>{{ 'common.status' | t }}</th>
        </tr></ng-template>
        <ng-template #body let-r>
          <tr class="clickable" [class.critical]="r.criticalResults > 0" (click)="open(r)">
            <td class="mono nowrap"><b>{{ r.requestNo }}</b></td>
            <td><b>{{ r.patient.name }}</b><div class="small muted">{{ r.patient.patientNo }} · {{ r.patient.age }} {{ 'common.years' | t }}</div></td>
            <td><div class="tests">@for (t of r.tests; track t) { <span class="pill mono">{{ t }}</span> }</div><div class="small muted">{{ r.prescriber }}</div></td>
            <td><p-tag [severity]="sev(r.priority)" [value]="'orders.priorities.' + r.priority | t" /></td>
            <td class="nowrap">{{ r.requestedAt | d: true }}</td>
            <td class="nowrap">
              @if (r.completedAt) { <span class="muted">—</span> }
              @else if (r.overdue) { <span class="flag"><i class="pi pi-clock"></i> {{ 'lab.overdue' | t }}</span> }
              @else if (r.dueAt) { {{ r.dueAt | hm }} }
            </td>
            <td>
              <div class="row wrap">
                <p-tag [severity]="sev(r.status)" [value]="'lab.status.' + r.status | t" />
                @if (r.resultsToValidate) { <span class="pill warn">{{ r.resultsToValidate }} {{ 'lab.toValidate' | t }}</span> }
                @if (r.criticalResults) { <span class="pill danger"><i class="pi pi-exclamation-triangle"></i>{{ r.criticalResults }}</span> }
              </div>
            </td>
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
    .stage .lbl { font-weight: 600; font-size: 13.5px; flex: 1; }
    .stage .val { font-size: 1.4rem; font-weight: 700; color: var(--navy); }
    .stage:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
    .tests { display: flex; gap: 4px; flex-wrap: wrap; margin-bottom: 2px; }
    .nowrap { white-space: nowrap; }
    tr.critical td:first-child { box-shadow: inset 4px 0 0 var(--alert); }
  `],
})
export class LabList implements OnInit, OnDestroy {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  readonly sev = sev;
  readonly today = new Date();

  readonly stage = signal<Stage>('to_collect');
  priority: string | null = null;
  readonly rows = signal<LabRow[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly first = signal(0);
  readonly count = signal<Partial<Record<Stage, number>>>({});
  private last: TableLazyLoadEvent = { first: 0, rows: 20 };
  private timer?: ReturnType<typeof setInterval>;

  readonly stages = computed(() => {
    const all: { key: Stage; icon: string; tone: string; show: boolean }[] = [
      { key: 'to_collect', icon: 'pi-user', tone: '', show: this.auth.can('lab:collect') },
      { key: 'to_receive', icon: 'pi-inbox', tone: 'teal', show: this.auth.can('lab:collect', 'lab:enter_results') },
      { key: 'to_enter', icon: 'pi-pencil', tone: 'amber', show: this.auth.can('lab:enter_results') },
      { key: 'to_validate', icon: 'pi-check-square', tone: 'rose', show: this.auth.can('lab:validate') },
      { key: 'all', icon: 'pi-list', tone: '', show: true },
    ];
    return all.filter((s) => s.show);
  });
  readonly priorityOpts = computed(() => { this.i18n.lang(); return ['routine', 'urgent', 'stat'].map((v) => ({ value: v, label: this.i18n.t(`orders.priorities.${v}`) })); });

  ngOnInit() {
    const saved = sessionStorage.getItem('mhv.labStage') as Stage | null;
    const first = this.stages()[0]?.key ?? 'all';
    this.stage.set(saved && this.stages().some((s) => s.key === saved) ? saved : first);
    void this.counts();
    this.timer = setInterval(() => { void this.counts(); void this.load(this.last, true); }, 30_000);
  }
  ngOnDestroy() { clearInterval(this.timer); }

  pick(s: Stage) { this.stage.set(s); sessionStorage.setItem('mhv.labStage', s); this.refresh(); }
  refresh() { this.first.set(0); void this.load({ ...this.last, first: 0 }); }
  open(r: LabRow) { void this.router.navigate(['/lab', r.id]); }

  async counts() {
    const out: Partial<Record<Stage, number>> = {};
    await Promise.all(this.stages().filter((s) => s.key !== 'all').map(async (s) => {
      const p = await this.api.get<Page<LabRow>>('/lab/requests', { stage: s.key, pageSize: 1 }, { silent: true }).catch(() => null);
      if (p) out[s.key] = p.meta.total;
    }));
    this.count.set(out);
  }

  async load(e: TableLazyLoadEvent, silent = false) {
    this.last = e;
    const pageSize = e.rows ?? 20;
    if (!silent) this.loading.set(true);
    try {
      const st = this.stage();
      const p = await this.api.get<Page<LabRow>>('/lab/requests', {
        page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, stage: st === 'all' ? undefined : st, priority: this.priority,
      }, { silent });
      this.rows.set(p.data); this.total.set(p.meta.total);
    } finally { this.loading.set(false); }
  }
}
