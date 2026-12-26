import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Select } from 'primeng/select';
import { DatePicker } from 'primeng/datepicker';
import { Checkbox } from 'primeng/checkbox';
import { Menu } from 'primeng/menu';
import { Skeleton } from 'primeng/skeleton';
import type { MenuItem } from 'primeng/api';
import { Api } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { AppChart } from '../../shared/chart';
import { isoDay } from '../patients/models';

export interface Kpi { value: number | null; previous?: number | null; changePct?: number | null }
type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Rapports : synthèse, activité clinique, finances, pharmacie, activité personnelle ; exports Excel (CDC § 9). */
@Component({
  selector: 'app-reports',
  imports: [FormsModule, NgTemplateOutlet, DecimalPipe, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Select, DatePicker, Checkbox, Menu, Skeleton, AppChart, TPipe, ...FORMAT_PIPES],
  templateUrl: './reports.html',
  styleUrl: './reports.scss',
})
export class Reports implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  readonly today = new Date();
  preset = 'thisMonth';
  range: Date[] | null = null;
  compare = true;
  tab = '';
  readonly loading = signal(false);
  readonly overview = signal<Obj | null>(null);
  readonly clinical = signal<Obj | null>(null);
  readonly finance = signal<Obj | null>(null);
  readonly pharmacy = signal<Obj | null>(null);
  readonly me = signal<Obj | null>(null);
  readonly asTable = signal<Record<string, boolean>>({});
  exportItems: MenuItem[] = [];

  readonly tabs = computed(() => {
    const t: { key: string; icon: string }[] = [];
    if (this.auth.can('reports:clinical', 'reports:finance', 'reports:pharmacy')) t.push({ key: 'overview', icon: 'pi-th-large' });
    if (this.auth.can('reports:clinical')) t.push({ key: 'clinical', icon: 'pi-heart' });
    if (this.auth.can('reports:finance')) t.push({ key: 'finance', icon: 'pi-wallet' });
    if (this.auth.can('reports:pharmacy')) t.push({ key: 'pharmacy', icon: 'pi-box' });
    if (this.auth.can('reports:own')) t.push({ key: 'me', icon: 'pi-user' });
    return t;
  });
  readonly presetOpts = computed(() => { this.i18n.lang(); return ['last7', 'last30', 'thisMonth', 'lastMonth', 'custom'].map((v) => ({ value: v, label: this.i18n.t(`rep.${v}`) })); });

  ngOnInit() {
    this.tab = sessionStorage.getItem('mhv.repTab') ?? this.tabs()[0]?.key ?? 'me';
    if (!this.tabs().some((t) => t.key === this.tab)) this.tab = this.tabs()[0]?.key ?? 'me';
    this.buildExports();
    void this.load();
  }

  period(): { from: string; to: string } {
    const today = new Date(); const d = (y: number, m: number, day: number) => new Date(y, m, day);
    const y = today.getFullYear(); const m = today.getMonth();
    switch (this.preset) {
      case 'last7': return { from: isoDay(new Date(Date.now() - 6 * 86_400_000)), to: isoDay(today) };
      case 'last30': return { from: isoDay(new Date(Date.now() - 29 * 86_400_000)), to: isoDay(today) };
      case 'lastMonth': return { from: isoDay(d(y, m - 1, 1)), to: isoDay(d(y, m, 0)) };
      case 'custom': if (this.range?.[0]) return { from: isoDay(this.range[0]), to: isoDay(this.range[1] ?? this.range[0]) }; break;
    }
    return { from: isoDay(d(y, m, 1)), to: isoDay(today) };
  }
  onPreset() { if (this.preset !== 'custom') void this.load(); }
  onRange() { if (this.range?.[0] && this.range?.[1]) void this.load(); }
  setTab(t: string) { this.tab = t; sessionStorage.setItem('mhv.repTab', t); void this.load(); }

  async load() {
    const q = { ...this.period(), compare: this.compare };
    this.loading.set(true);
    try {
      const get = (p: string) => this.api.get<Obj>(p, q, { silent: true }).catch(() => null);
      switch (this.tab) {
        case 'overview': this.overview.set(await get('/reports/overview')); break;
        case 'clinical': this.clinical.set(await get('/reports/clinical')); break;
        case 'finance': this.finance.set(await get('/reports/finance')); break;
        case 'pharmacy': this.pharmacy.set(await get('/reports/pharmacy')); break;
        case 'me': this.me.set(await get('/reports/me')); break;
      }
    } finally { this.loading.set(false); }
  }

  buildExports() {
    if (!this.auth.can('reports:export')) return;
    const sets = ['dashboard', 'consultations', 'invoices', 'payments', 'dispensations', 'stock-movements', 'stock'];
    this.exportItems = sets.map((s) => ({ label: this.i18n.t(`rep.datasets.${s}`), icon: 'pi pi-file-excel', command: () => void this.export(s) }));
  }
  async export(dataset: string) {
    this.notify.info(this.i18n.t('rep.exporting'));
    const { blob, name } = await this.api.file(`/reports/export/${dataset}`, { ...this.period(), compare: this.compare, format: 'xlsx' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  }

  col2(rows: Obj[] | undefined) { return (rows ?? []).map((r) => `${r['ageDays']} j`); }
  names(rows: Obj[] | undefined) { return (rows ?? []).map((r) => r['name']); }
  toggle(k: string) { this.asTable.update((x) => ({ ...x, [k]: !x[k] })); }
  day(s: string) { const [, m, d] = s.split('-'); return `${d}/${m}`; }
  days<T extends Obj>(rows: T[] | undefined) { return (rows ?? []).map((r) => this.day(r['day'])); }
  col<T extends Obj>(rows: T[] | undefined, k: string) { return (rows ?? []).map((r) => Number(r[k] ?? 0)); }
  /** Au-delà de 6 parts : les plus petites sont regroupées en « Autre ». */
  top6<T extends Obj>(rows: T[] | undefined, valueKey: string, labelKey: string) {
    const r = [...(rows ?? [])].sort((a, b) => b[valueKey] - a[valueKey]);
    if (r.length <= 6) return { labels: r.map((x) => x[labelKey]), data: r.map((x) => x[valueKey]) };
    const head = r.slice(0, 5); const rest = r.slice(5).reduce((s, x) => s + x[valueKey], 0);
    return { labels: [...head.map((x) => x[labelKey]), this.i18n.t('common.other')], data: [...head.map((x) => x[valueKey]), rest] };
  }
  /** Sens de la variation : vert si l'évolution est favorable, rouge sinon. */
  trend(k: Kpi | undefined, lowerIsBetter = false) {
    const c = k?.changePct; if (c === null || c === undefined || c === 0) return 'flat';
    return (c > 0) !== lowerIsBetter ? 'good' : 'bad';
  }
}
