import { AfterViewInit, Component, ElementRef, OnDestroy, effect, input, viewChild } from '@angular/core';
import {
  Chart, BarController, BarElement, LineController, LineElement, PointElement, DoughnutController, ArcElement,
  CategoryScale, LinearScale, Tooltip, Legend, Filler, type ChartConfiguration,
} from 'chart.js';

Chart.register(BarController, BarElement, LineController, LineElement, PointElement, DoughnutController, ArcElement, CategoryScale, LinearScale, Tooltip, Legend, Filler);

/**
 * Couleurs des séries, dans un ordre fixe (jamais recyclé) : vert de la charte puis bleu, orange, violet, jaune, rose.
 * Vérifié pour les daltonismes (écart ΔE ≥ 13 entre voisins) sur fond blanc. Au-delà de 6 séries : regrouper en « Autre ».
 */
export const SERIES = ['#1E7B34', '#257de0', '#f47230', '#6a4ce2', '#f2a600', '#ee7fac'];
const INK = '#586862';
const GRID = '#e7ebe9';
const nf = new Intl.NumberFormat('fr-FR');

export interface Series { label: string; data: number[]; color?: number }

/** Graphique léger : ligne, barres (verticales ou horizontales) ou anneau. */
@Component({
  selector: 'app-chart',
  template: `<div class="wrap" [style.height.px]="height()"><canvas #c role="img" [attr.aria-label]="ariaLabel()"></canvas></div>`,
  styles: [`.wrap { position: relative; width: 100%; }`],
})
export class AppChart implements AfterViewInit, OnDestroy {
  readonly type = input<'line' | 'bar' | 'hbar' | 'doughnut'>('line');
  readonly labels = input<string[]>([]);
  readonly series = input<Series[]>([]);
  readonly height = input(260);
  readonly unit = input('');
  readonly ariaLabel = input('');
  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('c');
  private chart?: Chart;

  private key = '';
  constructor() { effect(() => { this.labels(); this.series(); this.type(); if (this.chart) this.render(); }); }
  ngAfterViewInit() { this.render(); }
  ngOnDestroy() { this.chart?.destroy(); }

  private fmt = (v: number | string) => `${nf.format(Number(v))}${this.unit() ? ' ' + this.unit() : ''}`;

  private render() {
    // Les gabarits recalculent les tableaux à chaque passage : on ne redessine que si les données changent.
    const key = JSON.stringify([this.type(), this.labels(), this.series(), this.unit()]);
    if (key === this.key && this.chart) return;
    this.key = key;
    this.chart?.destroy();
    const t = this.type();
    const many = this.series().length > 1;
    const doughnut = t === 'doughnut';
    const datasets = this.series().map((s, i) => {
      const c = SERIES[(s.color ?? i) % SERIES.length];
      if (doughnut) return { label: s.label, data: s.data, backgroundColor: s.data.map((_, k) => SERIES[k % SERIES.length]), borderColor: '#fff', borderWidth: 2 };
      if (t === 'line') return { label: s.label, data: s.data, borderColor: c, backgroundColor: c + '1a', borderWidth: 2, pointRadius: 0, pointHoverRadius: 5, tension: 0.15, fill: !many };
      return { label: s.label, data: s.data, backgroundColor: c, borderRadius: 4, borderSkipped: 'start' as const, maxBarThickness: 28, borderColor: '#fff', borderWidth: many ? 1 : 0 };
    });
    const cfg: ChartConfiguration = {
      type: doughnut ? 'doughnut' : t === 'line' ? 'line' : 'bar',
      data: { labels: this.labels(), datasets: datasets as never },
      options: {
        responsive: true, maintainAspectRatio: false, animation: false,
        indexAxis: t === 'hbar' ? 'y' : 'x',
        interaction: { mode: doughnut ? 'nearest' : 'index', intersect: false },
        plugins: {
          legend: { display: many || doughnut, position: doughnut ? 'right' : 'top', align: 'start', labels: { color: INK, boxWidth: 10, boxHeight: 10, usePointStyle: true, font: { family: 'Inter Variable, Inter, sans-serif', size: 12 } } },
          tooltip: {
            backgroundColor: '#0A1F44', padding: 10, cornerRadius: 8, titleFont: { family: 'Inter Variable, sans-serif', weight: 600 }, bodyFont: { family: 'Inter Variable, sans-serif' },
            callbacks: { label: (ctx) => ` ${ctx.dataset.label ?? ''}${ctx.dataset.label ? ' : ' : ''}${this.fmt(Number(doughnut ? ctx.parsed : (t === 'hbar' ? ctx.parsed.x : ctx.parsed.y)))}` },
          },
        },
        cutout: doughnut ? '62%' : undefined,
        scales: doughnut ? {} : {
          x: { grid: { display: t === 'hbar', color: GRID }, border: { color: '#c9d1cd' }, ticks: { color: INK, maxRotation: 0, autoSkip: true, autoSkipPadding: 12, font: { size: 11 }, ...(t === 'hbar' ? { callback: (v: number | string) => this.fmt(v) } : {}) } },
          y: { beginAtZero: true, grid: { display: t !== 'hbar', color: GRID }, border: { display: false }, ticks: { color: INK, font: { size: 11 }, ...(t === 'hbar' ? {} : { callback: (v: number | string) => this.fmt(v) }) } },
        },
      } as never,
    };
    this.chart = new Chart(this.canvas().nativeElement, cfg);
    requestAnimationFrame(() => this.chart?.resize());
  }
}
