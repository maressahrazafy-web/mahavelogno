import { Component, ElementRef, computed, inject, model, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Dialog } from 'primeng/dialog';
import { Api } from '../core/api';
import { TPipe, I18n } from '../core/i18n.service';
import { Notify } from '../core/notify.service';

interface Hit { id: string; title: string; subtitle: string; route: string; exact?: boolean }
interface Group { type: string; label: string; items: Hit[] }

const ICON: Record<string, string> = {
  patients: 'pi-user', invoices: 'pi-file', payments: 'pi-receipt', prescriptions: 'pi-file-edit', lab_requests: 'pi-filter', imaging_requests: 'pi-image',
  stays: 'pi-building', dispensations: 'pi-box', certificates: 'pi-verified', drugs: 'pi-tablet', staff: 'pi-id-card',
};
/** Écrans déjà disponibles dans l'interface ; les autres arrivent dans les prochaines livraisons. */
const READY = ['/patients/', '/consultations/', '/lab/', '/imaging/', '/billing/invoices/', '/hospital/stays/', '/pharmacy/dispensations/', '/pharmacy/prescriptions/'];

@Component({
  selector: 'app-search-dialog',
  imports: [Dialog, FormsModule, TPipe],
  template: `
  <p-dialog [(visible)]="visible" [modal]="true" [dismissableMask]="true" [showHeader]="false" [style]="{ width: 'min(680px, 94vw)', top: '-12vh' }" styleClass="search-dlg" (onShow)="focus()">
    <div class="sd-input">
      <i class="pi pi-search"></i>
      <input #box [(ngModel)]="q" (ngModelChange)="type($event)" (keydown)="key($event)" [placeholder]="'shell.searchPlaceholder' | t" autocomplete="off" spellcheck="false" />
      <kbd>Esc</kbd>
    </div>
    <div class="sd-body">
      @if (q.trim().length < 2) {
        <div class="sd-help"><i class="pi pi-lightbulb"></i> {{ 'shell.searchHelp' | t }}</div>
      } @else if (loading() && !groups().length) {
        <div class="sd-help">{{ 'common.loading' | t }}</div>
      } @else if (!groups().length) {
        <div class="sd-help">{{ 'common.noResult' | t }}</div>
      }
      @for (g of groups(); track g.type) {
        <div class="sd-group">{{ g.label }}</div>
        @for (h of g.items; track h.id) {
          <button class="sd-hit" [class.active]="flat()[cursor()] === h" (mouseenter)="cursor.set(flat().indexOf(h))" (click)="go(h)">
            <span class="sd-ic"><i class="pi {{ icon(g.type) }}"></i></span>
            <span class="sd-txt"><b>{{ h.title }}</b><small>{{ h.subtitle }}</small></span>
            @if (h.exact) { <span class="pill">✓</span> }
            <i class="pi pi-arrow-right sd-go"></i>
          </button>
        }
      }
    </div>
  </p-dialog>`,
  styles: [`
    :host ::ng-deep .search-dlg .p-dialog-content { padding: 0; border-radius: 16px; overflow: hidden; }
    .sd-input { display: flex; align-items: center; gap: 12px; padding: 16px 18px; border-bottom: 1px solid var(--line); }
    .sd-input i { color: var(--ink-soft); font-size: 1.1rem; }
    .sd-input input { flex: 1; border: 0; outline: 0; font: inherit; font-size: 1.05rem; color: var(--ink); background: transparent; }
    kbd { font-family: var(--font); font-size: 11px; border: 1px solid var(--line); border-radius: 6px; padding: 2px 6px; color: var(--ink-soft); }
    .sd-body { max-height: 60vh; overflow: auto; padding: 8px; }
    .sd-help { padding: 22px 14px; color: var(--ink-soft); display: flex; gap: 10px; align-items: center; }
    .sd-group { font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--ink-soft); padding: 10px 10px 4px; }
    .sd-hit { width: 100%; display: flex; align-items: center; gap: 12px; padding: 9px 10px; border: 0; background: transparent; border-radius: 10px; cursor: pointer; text-align: left; font: inherit; color: inherit; }
    .sd-hit.active { background: color-mix(in srgb, var(--brand) 8%, white); }
    .sd-ic { width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; background: var(--bg); color: var(--brand); flex: none; }
    .sd-txt { display: flex; flex-direction: column; flex: 1; min-width: 0; }
    .sd-txt small { color: var(--ink-soft); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .sd-go { color: var(--ink-soft); opacity: 0; } .sd-hit.active .sd-go { opacity: 1; }
  `],
})
export class SearchDialog {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  readonly visible = model(false);
  readonly box = viewChild<ElementRef<HTMLInputElement>>('box');
  q = '';
  readonly groups = signal<Group[]>([]);
  readonly loading = signal(false);
  readonly cursor = signal(0);
  readonly flat = computed(() => this.groups().flatMap((g) => g.items));
  private timer?: ReturnType<typeof setTimeout>;
  private seq = 0;

  focus() { setTimeout(() => this.box()?.nativeElement.focus(), 30); }
  icon(t: string) { return ICON[t] ?? 'pi-circle'; }

  type(v: string) {
    clearTimeout(this.timer);
    if (v.trim().length < 2) { this.groups.set([]); return; }
    this.timer = setTimeout(async () => {
      const n = ++this.seq;
      this.loading.set(true);
      try {
        const r = await this.api.get<{ groups: Group[] }>('/search', { q: v.trim(), limit: 5 }, { silent: true });
        if (n === this.seq) { this.groups.set(r.groups); this.cursor.set(0); }
      } catch { if (n === this.seq) this.groups.set([]); }
      finally { if (n === this.seq) this.loading.set(false); }
    }, 220);
  }

  key(e: KeyboardEvent) {
    const n = this.flat().length;
    if (e.key === 'ArrowDown') { e.preventDefault(); this.cursor.update((c) => (n ? (c + 1) % n : 0)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.cursor.update((c) => (n ? (c - 1 + n) % n : 0)); }
    else if (e.key === 'Enter' && n) { e.preventDefault(); this.go(this.flat()[this.cursor()]); }
  }

  go(h: Hit) {
    // L'API renvoie les chemins de ses ressources ; on les traduit vers les écrans.
    const route = h.route.replace(/^\/lab\/requests\//, '/lab/').replace(/^\/imaging\/requests\//, '/imaging/').replace(/^\/prescriptions\//, '/pharmacy/prescriptions/');
    if (READY.some((p) => route.startsWith(p))) {
      this.visible.set(false);
      this.q = ''; this.groups.set([]);
      void this.router.navigateByUrl(route);
    } else {
      this.notify.info(`${h.title} — ${this.i18n.t('nav.soon')}`);
    }
  }
}
