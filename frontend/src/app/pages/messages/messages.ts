import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { DecimalPipe } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Tabs, TabList, Tab, TabPanels, TabPanel } from 'primeng/tabs';
import { Button } from 'primeng/button';
import { Tag } from 'primeng/tag';
import { Dialog } from 'primeng/dialog';
import { InputText } from 'primeng/inputtext';
import { Select } from 'primeng/select';
import { SelectButton } from 'primeng/selectbutton';
import { ToggleSwitch } from 'primeng/toggleswitch';
import { Textarea } from 'primeng/textarea';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';
import { AppChart } from '../../shared/chart';

interface Msg {
  id: string; channel: string; template: string | null; templateLabel: string | null; recipient: string; patient: { id: string; patientNo: string; name: string } | null;
  status: string; preview: string; scheduledAt: string | null; sentAt: string | null; deliveredAt: string | null; attempts: number; segments: number | null; error: string | null; createdAt: string;
  body?: string; subject?: string | null;
}
interface Stats {
  month: string; gateways: { sms: string; email: string };
  sms: { sent: number; delivered: number; failed: number; queued: number; cancelled: number; failureRatePct: number; segments: number; estimatedCostAr: number; unitCostAr: number; byOperator: { operator: string; messages: number; segments: number }[] };
  email: { sent: number; delivered: number; failed: number; queued: number; cancelled: number; failureRatePct: number };
  byTemplate: { code: string; label: string; sent: number }[];
}
interface Tpl { code: string; label: string; channel: string; language: string; subject: string | null; body: string; isActive: boolean; updatedAt: string; variables: string[]; sms?: { encoding: string; characters: number; segments: number } }
interface Preview { text: string; encoding?: string; characters?: number; segments?: number; subject?: string }

/** Messages : supervision des SMS et e-mails (file, échecs, relance), modèles bilingues, message de test (CDC § 3.13). */
@Component({
  selector: 'app-messages',
  imports: [FormsModule, DecimalPipe, Tabs, TabList, Tab, TabPanels, TabPanel, Button, Tag, Dialog, InputText, Select, SelectButton, ToggleSwitch, Textarea, IconField, InputIcon, TableModule, AppChart, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'msg.title' | t }}</h1>
        @if (stats(); as s) { <div class="sub">{{ 'msg.gateways' | t }} : SMS <b>{{ gw(s.gateways.sms) }}</b> · E-mail <b>{{ gw(s.gateways.email) }}</b></div> }</div>
      <div class="toolbar">
        @if (auth.can('notifications:manage')) { <p-button [label]="'msg.dispatch' | t" icon="pi pi-send" severity="secondary" [outlined]="true" (onClick)="dispatch()" [loading]="busy()" /> }
      </div>
    </div>
    @if (stats()?.gateways?.sms === 'simulation') { <div class="alert-strip info"><i class="pi pi-info-circle"></i>{{ 'msg.simulation' | t }}</div> }

    <p-tabs [(value)]="tab" scrollable>
      <p-tablist>
        @if (auth.can('notifications:manage')) { <p-tab value="sup"><i class="pi pi-chart-bar"></i> {{ 'msg.supervision' | t }}</p-tab> }
        @if (auth.can('admin:settings')) { <p-tab value="tpl"><i class="pi pi-file-edit"></i> {{ 'msg.templates' | t }}</p-tab> }
        @if (auth.can('notifications:manage')) { <p-tab value="test"><i class="pi pi-send"></i> {{ 'msg.test' | t }}</p-tab> }
      </p-tablist>
      <p-tabpanels>
        <p-tabpanel value="sup">
          @if (stats(); as s) {
            <div class="tiles">
              <div class="card tile"><span class="lbl">{{ 'msg.sent' | t }} (SMS)</span><span class="val">{{ s.sms.sent }}</span><span class="small muted">{{ 'msg.delivered' | t }} {{ s.sms.delivered }}</span></div>
              <div class="card tile"><span class="lbl">{{ 'msg.failureRate' | t }}</span><span class="val" [class.bad]="s.sms.failureRatePct > 5">{{ s.sms.failureRatePct | number: '1.0-1':'fr-MG' }} %</span><span class="small muted">{{ 'msg.failed' | t }} {{ s.sms.failed }}</span></div>
              <div class="card tile"><span class="lbl">{{ 'msg.queued' | t }}</span><span class="val">{{ s.sms.queued + s.email.queued }}</span></div>
              <div class="card tile"><span class="lbl">{{ 'msg.cost' | t }}</span><span class="val">{{ s.sms.estimatedCostAr | ar }}</span><span class="small muted">{{ s.sms.segments }} × {{ s.sms.unitCostAr }} Ar</span></div>
            </div>
            <div class="grid cols-2" style="margin-bottom: 16px">
              <div class="card"><div class="card-title"><h3>{{ 'msg.byOperator' | t }}</h3></div>
                <app-chart type="doughnut" [height]="180" [labels]="opLabels()" [series]="[{ label: ('msg.sent' | t), data: opData() }]" />
                <table class="t"><tbody>@for (o of s.sms.byOperator; track o.operator) { <tr><td>{{ o.operator }}</td><td class="n">{{ o.messages }}</td></tr> }</tbody></table></div>
              <div class="card"><div class="card-title"><h3>{{ 'msg.byTemplate' | t }}</h3></div>
                @for (b of s.byTemplate; track b.code) { <div class="line small"><span class="grow">{{ b.label }}</span><b>{{ b.sent }}</b></div> }</div>
            </div>
          }
          <div class="filters">
            <p-iconfield class="grow"><p-inputicon styleClass="pi pi-search" /><input pInputText class="w-full" [(ngModel)]="q" (ngModelChange)="soon()" [placeholder]="'msg.recipient' | t" /></p-iconfield>
            <p-select [options]="statusOpts()" [(ngModel)]="status" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'common.status' | t" (onChange)="refresh()" />
            <p-select [options]="channelOpts()" [(ngModel)]="channel" optionLabel="label" optionValue="value" [showClear]="true" [placeholder]="'msg.channel' | t" (onChange)="refresh()" />
          </div>
          <div class="card flush">
            <p-table [value]="rows()" [lazy]="true" (onLazyLoad)="load($event)" [paginator]="true" [rows]="20" [totalRecords]="total()" [first]="first()" [loading]="loading()" [rowHover]="true" dataKey="id">
              <ng-template #header><tr><th>{{ 'msg.channel' | t }}</th><th>{{ 'msg.recipient' | t }}</th><th>{{ 'msg.template' | t }}</th><th>{{ 'msg.scheduledAt' | t }}</th><th>{{ 'common.status' | t }}</th></tr></ng-template>
              <ng-template #body let-m>
                <tr class="clickable" (click)="open(m)">
                  <td><i class="pi" [class.pi-mobile]="m.channel === 'sms'" [class.pi-envelope]="m.channel === 'email'"></i> {{ 'msg.channels.' + m.channel | t }}</td>
                  <td><span class="mono small">{{ m.recipient }}</span>@if (m.patient) { <div class="tiny muted">{{ m.patient.name }}</div> }</td>
                  <td class="small">{{ m.templateLabel ?? '—' }}<div class="tiny muted ell">{{ m.preview }}</div></td>
                  <td class="nowrap small">{{ (m.sentAt ?? m.scheduledAt ?? m.createdAt) | d: true }}</td>
                  <td><p-tag [severity]="msgSev(m.status)" [value]="'msg.status.' + m.status | t" />@if (m.error) { <div class="tiny flag ell">{{ m.error }}</div> }</td>
                </tr>
              </ng-template>
              <ng-template #emptymessage><tr><td colspan="5"><div class="empty">{{ 'common.noResult' | t }}</div></td></tr></ng-template>
            </p-table>
          </div>
        </p-tabpanel>

        <p-tabpanel value="tpl">
          <div class="filters"><p-selectbutton [options]="langOpts" [(ngModel)]="tplLang" optionLabel="label" optionValue="value" [allowEmpty]="false" />
            <p-selectbutton [options]="channelOpts()" [(ngModel)]="tplChannel" optionLabel="label" optionValue="value" [allowEmpty]="false" /></div>
          <div class="tpls">
            @for (t of tplFiltered(); track t.code + t.channel + t.language) {
              <button type="button" class="card tpl" [class.off]="!t.isActive" (click)="editTpl(t)">
                <div class="row"><b class="grow">{{ t.label }}</b><span class="pill">{{ t.language.toUpperCase() }}</span></div>
                <div class="small body">{{ t.body }}</div>
                @if (t.sms) { <div class="tiny muted">{{ t.sms.characters }} {{ 'msg.characters' | t }} · {{ t.sms.segments }} SMS · {{ t.sms.encoding }}</div> }
              </button>
            }
          </div>
        </p-tabpanel>

        <p-tabpanel value="test">
          <div class="card" style="max-width: 560px">
            <div class="stack">
              <p-selectbutton [options]="channelOpts()" [(ngModel)]="testChannel" optionLabel="label" optionValue="value" [allowEmpty]="false" />
              <div class="field"><label>{{ 'msg.recipient' | t }}</label><input pInputText [(ngModel)]="testTo" [placeholder]="testChannel === 'sms' ? '034 12 345 67' : 'nom@exemple.mg'" /></div>
              <div class="field"><label>{{ 'msg.body' | t }}</label><textarea pTextarea [(ngModel)]="testText" rows="3"></textarea></div>
              <div class="row end"><p-button [label]="'msg.sendTest' | t" icon="pi pi-send" [disabled]="!testTo.trim()" (onClick)="sendTest()" /></div>
            </div>
          </div>
        </p-tabpanel>
      </p-tabpanels>
    </p-tabs>
  </div>

  <p-dialog [visible]="!!msg()" (visibleChange)="!$event && msg.set(null)" [modal]="true" [header]="msg()?.templateLabel ?? ('msg.channels.' + (msg()?.channel ?? 'sms') | t)" [style]="{ width: 'min(600px, 96vw)' }">
    @if (msg(); as m) {
      <dl class="dl">
        <dt>{{ 'msg.recipient' | t }}</dt><dd class="mono">{{ m.recipient }}@if (m.patient) { · {{ m.patient.name }} }</dd>
        <dt>{{ 'common.status' | t }}</dt><dd><p-tag [severity]="msgSev(m.status)" [value]="'msg.status.' + m.status | t" /></dd>
        <dt>{{ 'msg.scheduledAt' | t }}</dt><dd>{{ m.scheduledAt ? (m.scheduledAt | d: true) : '—' }}</dd>
        <dt>{{ 'msg.sentAt' | t }}</dt><dd>{{ m.sentAt ? (m.sentAt | d: true) : '—' }}</dd>
        <dt>{{ 'msg.attempts' | t }}</dt><dd>{{ m.attempts }}@if (m.segments) { · {{ m.segments }} SMS }</dd>
        @if (m.error) { <dt>{{ 'msg.error' | t }}</dt><dd class="flag">{{ m.error }}</dd> }
      </dl>
      @if (m.subject) { <div class="section-label" style="margin-top: 12px">{{ 'msg.subject' | t }}</div><div>{{ m.subject }}</div> }
      <div class="bubble">{{ m.body ?? m.preview }}</div>
    }
    <ng-template #footer>
      @if (msg()?.status === 'failed' || msg()?.status === 'cancelled') { <p-button [label]="'msg.retry' | t" icon="pi pi-replay" (onClick)="retry()" /> }
      @if (msg()?.status === 'queued') { <p-button [label]="'msg.cancel' | t" icon="pi pi-times" severity="danger" [outlined]="true" (onClick)="cancelMsg()" /> }
      <p-button [label]="'common.close' | t" [text]="true" severity="secondary" (onClick)="msg.set(null)" />
    </ng-template>
  </p-dialog>

  <p-dialog [visible]="!!tpl()" (visibleChange)="!$event && tpl.set(null)" [modal]="true" [header]="('msg.editTemplate' | t) + ' · ' + (tpl()?.label ?? '')" [style]="{ width: 'min(760px, 96vw)' }">
    @if (tpl(); as t) {
      <div class="stack">
        <div class="small muted"><span class="mono">{{ t.code }}</span> · {{ 'msg.channels.' + t.channel | t }} · {{ t.language.toUpperCase() }}</div>
        @if (t.channel === 'email') { <div class="field"><label>{{ 'msg.subject' | t }}</label><input pInputText [(ngModel)]="tplSubject" (ngModelChange)="previewSoon()" /></div> }
        <div class="field"><label>{{ 'msg.body' | t }}</label><textarea pTextarea [(ngModel)]="tplBody" (ngModelChange)="previewSoon()" rows="5" [autoResize]="true" class="mono-ish"></textarea></div>
        <div class="vars"><span class="tiny muted">{{ 'msg.variables' | t }} :</span>@for (v of t.variables; track v) { <button type="button" class="pill var" (click)="insertVar(v)">{{ varLabel(v) }}</button> }</div>
        <label class="chk"><p-toggleswitch [(ngModel)]="tplActive" /> {{ 'msg.active' | t }}</label>
        @if (preview(); as p) {
          <div class="section-label">{{ 'msg.preview' | t }}</div>
          <div class="bubble">@if (p.subject) { <b>{{ p.subject }}</b><br /> }{{ p.text }}</div>
          @if (p.characters) { <div class="tiny" [class.flag]="(p.segments ?? 1) > 1">{{ p.characters }} {{ 'msg.characters' | t }} · {{ p.segments }} SMS · {{ 'msg.encoding' | t }} {{ p.encoding }}</div> }
        }
      </div>
    }
    <ng-template #footer><p-button [label]="'common.cancel' | t" [text]="true" severity="secondary" (onClick)="tpl.set(null)" />
      <p-button [label]="'common.save' | t" icon="pi pi-check" [disabled]="!tplBody.trim()" (onClick)="saveTpl()" /></ng-template>
  </p-dialog>`,
  styles: [`
    .alert-strip { margin-bottom: 12px; }
    .tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(200px, 100%), 1fr)); gap: 14px; margin-bottom: 16px; }
    .tile { display: flex; flex-direction: column; gap: 4px; }
    .tile .lbl { font-size: 12.5px; font-weight: 600; color: var(--ink-soft); }
    .tile .val { font-size: 1.5rem; font-weight: 700; color: var(--navy); } .tile .val.bad { color: var(--danger); }
    .filters { display: flex; gap: 10px; flex-wrap: wrap; margin-bottom: 12px; align-items: center; } .filters .grow { min-width: 220px; }
    .t { width: 100%; border-collapse: collapse; font-size: 13px; margin-top: 8px; } .t td { padding: 5px 6px; border-bottom: 1px solid var(--line); } .n { text-align: right; }
    .nowrap { white-space: nowrap; } .tiny { font-size: 11.5px; }
    .ell { max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .tpls { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(320px, 100%), 1fr)); gap: 14px; }
    .tpl { all: unset; box-sizing: border-box; cursor: pointer; display: flex; flex-direction: column; gap: 8px; padding: 14px 16px; background: #fff; border: 1px solid var(--line); border-radius: 14px; box-shadow: var(--shadow); }
    .tpl:hover { border-color: color-mix(in srgb, var(--brand) 40%, white); } .tpl.off { opacity: .55; } .tpl:focus-visible { outline: 2px solid var(--brand); }
    .tpl .body { color: var(--ink); line-height: 1.45; }
    .bubble { margin-top: 10px; background: #ecf7ee; border-radius: 14px 14px 14px 4px; padding: 12px 14px; font-size: 14px; line-height: 1.45; white-space: pre-wrap; }
    .vars { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .var { cursor: pointer; font-family: var(--mono, monospace); font-size: 11.5px; }
    :host ::ng-deep .p-tabpanels { padding: 16px 0 0; background: transparent; }
    :host ::ng-deep .p-tablist-tab-list { background: transparent; }
  `],
})
export class Messages implements OnInit {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  tab = this.auth.can('notifications:manage') ? 'sup' : 'tpl';
  readonly busy = signal(false);
  readonly stats = signal<Stats | null>(null);
  q = ''; status: string | null = null; channel: string | null = null;
  readonly rows = signal<Msg[]>([]); readonly total = signal(0); readonly first = signal(0); readonly loading = signal(false);
  private last: TableLazyLoadEvent = { first: 0, rows: 20 };
  private t?: ReturnType<typeof setTimeout>;
  readonly msg = signal<Msg | null>(null);
  readonly tpls = signal<Tpl[]>([]);
  tplLang = 'fr'; tplChannel = 'sms';
  readonly tpl = signal<Tpl | null>(null);
  tplBody = ''; tplSubject = ''; tplActive = true;
  readonly preview = signal<Preview | null>(null);
  private pt?: ReturnType<typeof setTimeout>;
  testChannel = 'sms'; testTo = ''; testText = '';
  readonly langOpts = [{ value: 'fr', label: 'Français' }, { value: 'mg', label: 'Malagasy' }];

  readonly statusOpts = computed(() => { this.i18n.lang(); return ['queued', 'sending', 'sent', 'delivered', 'failed', 'cancelled'].map((v) => ({ value: v, label: this.i18n.t(`msg.status.${v}`) })); });
  readonly channelOpts = computed(() => { this.i18n.lang(); return ['sms', 'email'].map((v) => ({ value: v, label: this.i18n.t(`msg.channels.${v}`) })); });
  readonly opLabels = computed(() => (this.stats()?.sms.byOperator ?? []).map((o) => o.operator));
  readonly opData = computed(() => (this.stats()?.sms.byOperator ?? []).map((o) => o.messages));
  tplFiltered() { return this.tpls().filter((t) => t.language === this.tplLang && t.channel === this.tplChannel); }

  ngOnInit() {
    if (this.auth.can('notifications:manage')) void this.loadStats();
    if (this.auth.can('admin:settings')) void this.loadTpls();
  }
  gw(g: string) { return g === 'simulation' ? this.i18n.t('msg.simulation').split(' (')[0] : g; }
  msgSev(s: string) { return s === 'delivered' ? 'success' : s === 'sent' ? 'info' : s === 'failed' ? 'danger' : s === 'queued' || s === 'sending' ? 'warn' : 'secondary'; }
  async loadStats() { this.stats.set(await this.api.get<Stats>('/notifications/stats', undefined, { silent: true }).catch(() => null)); }
  soon() { clearTimeout(this.t); this.t = setTimeout(() => this.refresh(), 300); }
  refresh() { this.first.set(0); void this.load({ ...this.last, first: 0 }); }
  async load(e: TableLazyLoadEvent) {
    this.last = e; const pageSize = e.rows ?? 20; this.loading.set(true);
    try { const p = await this.api.get<Page<Msg>>('/notifications', { page: Math.floor((e.first ?? 0) / pageSize) + 1, pageSize, q: this.q.trim() || undefined, status: this.status, channel: this.channel }); this.rows.set(p.data); this.total.set(p.meta.total); }
    finally { this.loading.set(false); }
  }
  async open(m: Msg) { this.msg.set(await this.api.get<Msg>(`/notifications/${m.id}`)); }
  async retry() { const m = this.msg(); if (!m) return; await this.api.post(`/notifications/${m.id}/retry`, {}); this.notify.ok(this.i18n.t('msg.retried')); this.msg.set(null); this.refresh(); }
  async cancelMsg() { const m = this.msg(); if (!m) return; await this.api.post(`/notifications/${m.id}/cancel`, {}); this.notify.ok(this.i18n.t('msg.cancelledOk')); this.msg.set(null); this.refresh(); }
  async dispatch() {
    this.busy.set(true);
    try { await this.api.post('/notifications/dispatch', {}); this.notify.ok(this.i18n.t('msg.dispatched')); await this.loadStats(); this.refresh(); } finally { this.busy.set(false); }
  }

  async loadTpls() { this.tpls.set(await this.api.get<Tpl[]>('/notifications/templates')); }
  editTpl(t: Tpl) { this.tpl.set(t); this.tplBody = t.body; this.tplSubject = t.subject ?? ''; this.tplActive = t.isActive; this.preview.set(null); void this.doPreview(); }
  varLabel(v: string) { return '{' + '{' + v + '}' + '}'; }
  insertVar(v: string) { this.tplBody = `${this.tplBody}{{${v}}}`; this.previewSoon(); }
  previewSoon() { clearTimeout(this.pt); this.pt = setTimeout(() => void this.doPreview(), 400); }
  async doPreview() {
    const t = this.tpl(); if (!t) return;
    const p = await this.api.post<Preview>('/notifications/templates/preview', { code: t.code, channel: t.channel, language: t.language, body: this.tplBody, subject: t.channel === 'email' ? this.tplSubject : undefined }, { silent: true }).catch(() => null);
    this.preview.set(p);
  }
  async saveTpl() {
    const t = this.tpl(); if (!t) return;
    await this.api.put(`/notifications/templates/${t.code}/${t.channel}/${t.language}`, { body: this.tplBody, subject: t.channel === 'email' ? this.tplSubject || undefined : undefined, isActive: this.tplActive });
    this.notify.ok(this.i18n.t('msg.templateSaved')); this.tpl.set(null); await this.loadTpls();
  }
  async sendTest() {
    await this.api.post('/notifications/test', { channel: this.testChannel, recipient: this.testTo.trim(), text: this.testText.trim() || undefined });
    this.notify.ok(this.i18n.t('msg.testSent')); if (this.auth.can('notifications:manage')) { await this.loadStats(); this.refresh(); }
  }
}
