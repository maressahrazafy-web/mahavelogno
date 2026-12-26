import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Button } from 'primeng/button';
import { Password } from 'primeng/password';
import { InputOtp } from 'primeng/inputotp';
import { Tag } from 'primeng/tag';
import { Message } from 'primeng/message';
import { Dialog } from 'primeng/dialog';
import { Api, apiMessage } from '../../core/api';
import { AuthService, type Tokens } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { FORMAT_PIPES } from '../../core/format';

interface Status { enabled: boolean; enabledAt: string | null; setupInProgress: boolean; recoveryCodesRemaining: number; required: boolean; recommended: boolean; sensitiveRoles: string[]; configured: boolean }
interface Setup { otpauthUri: string; qrCode: string; manualKey: string; issuer: string; account: string }

@Component({
  selector: 'app-security',
  imports: [FormsModule, Button, Password, InputOtp, Tag, Message, Dialog, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page" style="max-width: 980px">
    <div class="page-head"><div><h1>{{ 'security.title' | t }}</h1></div></div>
    @if (required) { <div class="alert-strip" style="margin-bottom: 18px"><i class="pi pi-lock"></i>{{ 'security.setupRequired' | t }}</div> }

    <div class="grid cols-2">
      <div class="card">
        <div class="card-title"><h2><i class="pi pi-user"></i>{{ 'security.profile' | t }}</h2></div>
        <dl class="dl">
          <dt>{{ 'auth.email' | t }}</dt><dd>{{ auth.me()?.email }}</dd>
          <dt>{{ 'security.roles' | t }}</dt><dd>@for (r of auth.me()?.roles ?? []; track r) { <span class="pill" style="margin-right: 4px">{{ 'roles.' + r | t }}</span> }</dd>
          @if (auth.me()?.staff; as s) { <dt>Service</dt><dd>{{ s.department ?? '—' }}{{ s.specialty ? ' · ' + s.specialty : '' }}</dd> }
          <dt>{{ 'security.lastLogin' | t }}</dt><dd>{{ auth.me()?.lastLoginAt | d: true }}</dd>
        </dl>
      </div>

      <div class="card">
        <div class="card-title">
          <h2><i class="pi pi-shield"></i>{{ 'security.mfa' | t }}</h2>
          @if (status(); as s) { <p-tag [severity]="s.enabled ? 'success' : s.required ? 'danger' : 'secondary'" [value]="(s.enabled ? 'security.mfaOn' : 'security.mfaOff') | t" /> }
        </div>
        @if (status(); as s) {
          <p class="muted">{{ 'security.mfaIntro' | t }}</p>
          @if (s.required) { <p class="small"><b>{{ 'security.mfaRequired' | t }}</b></p> }
          @else if (s.recommended && !s.enabled) { <p class="small">{{ 'security.mfaRecommended' | t }}</p> }
          @if (!s.configured) { <p-message severity="warn">MFA_ENCRYPTION_KEY</p-message> }
          @if (s.enabled) {
            <p>{{ 'security.codesLeft' | t }} : <b>{{ s.recoveryCodesRemaining }}</b></p>
            <div class="row wrap">
              <p-button [label]="'security.regenerate' | t" icon="pi pi-refresh" severity="secondary" (onClick)="action.set('codes')" />
              @if (!s.required) { <p-button [label]="'security.disable' | t" icon="pi pi-times" severity="danger" [outlined]="true" (onClick)="action.set('disable')" /> }
            </div>
          } @else if (!setup()) {
            <p-button [label]="'security.enable' | t" icon="pi pi-qrcode" (onClick)="start()" [loading]="busy()" [disabled]="!s.configured" />
          }
        }
      </div>
    </div>

    @if (setup(); as st) {
      <div class="card" style="margin-top: 18px">
        <div class="grid cols-2" style="align-items: center">
          <div class="stack">
            <h3>{{ 'security.step1' | t }}</h3>
            <img [src]="st.qrCode" alt="QR code" width="220" height="220" style="border-radius: 12px; border: 1px solid var(--line); background: white" />
            <div class="small muted">{{ 'security.manualKey' | t }}</div>
            <div class="row"><code class="mono" style="font-size: 15px; letter-spacing: .08em">{{ st.manualKey }}</code>
              <p-button icon="pi pi-copy" [text]="true" (onClick)="copy(st.manualKey)" /></div>
          </div>
          <form class="stack" (ngSubmit)="enable()">
            <h3>{{ 'security.step2' | t }}</h3>
            <p-inputotp name="code" [(ngModel)]="code" [length]="6" [integerOnly]="true" />
            <div class="field"><label>{{ 'auth.password' | t }}</label>
              <p-password name="pw" [(ngModel)]="password" [feedback]="false" [toggleMask]="true" autocomplete="current-password" /></div>
            @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
            <p-button type="submit" [label]="'security.enable' | t" icon="pi pi-check" [loading]="busy()" [disabled]="code.length !== 6 || !password" />
          </form>
        </div>
      </div>
    }
  </div>

  <p-dialog [visible]="!!codes()" (visibleChange)="!$event && codes.set(null)" [modal]="true" [header]="'security.codesTitle' | t" [style]="{ width: 'min(520px, 94vw)' }">
    <p class="muted">{{ 'security.codesHelp' | t }}</p>
    <div class="codes">@for (c of codes() ?? []; track c) { <code class="mono">{{ c }}</code> }</div>
    <ng-template #footer>
      <p-button [label]="'security.copy' | t" icon="pi pi-copy" severity="secondary" (onClick)="copy((codes() ?? []).join('\\n'))" />
      <p-button [label]="'common.print' | t" icon="pi pi-print" severity="secondary" (onClick)="printCodes()" />
      <p-button [label]="'common.close' | t" (onClick)="codes.set(null)" />
    </ng-template>
  </p-dialog>

  <p-dialog [visible]="!!action()" (visibleChange)="!$event && action.set(null)" [modal]="true" [header]="(action() === 'disable' ? 'security.disable' : 'security.regenerate') | t" [style]="{ width: 'min(440px, 94vw)' }">
    <form class="stack" (ngSubmit)="confirmAction()">
      <p-inputotp name="c2" [(ngModel)]="code" [length]="6" [integerOnly]="true" />
      <div class="field"><label>{{ 'auth.password' | t }}</label><p-password name="p2" [(ngModel)]="password" [feedback]="false" [toggleMask]="true" /></div>
      @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
      <p-button type="submit" [label]="'common.confirm' | t" [severity]="action() === 'disable' ? 'danger' : 'primary'" [loading]="busy()" [disabled]="code.length !== 6 || !password" />
    </form>
  </p-dialog>`,
  styles: [`.codes { display: grid; grid-template-columns: repeat(2, 1fr); gap: 8px; } .codes code { background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px; text-align: center; font-size: 15px; letter-spacing: .06em; }`],
})
export class Security {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  private readonly router = inject(Router);
  readonly required = inject(ActivatedRoute).snapshot.queryParamMap.has('required');
  readonly status = signal<Status | null>(null);
  readonly setup = signal<Setup | null>(null);
  readonly codes = signal<string[] | null>(null);
  readonly action = signal<'disable' | 'codes' | null>(null);
  readonly busy = signal(false);
  readonly error = signal('');
  code = ''; password = '';

  constructor() { void this.load(); }
  async load() { this.status.set(await this.api.get<Status>('/auth/mfa')); }

  async start() {
    this.busy.set(true);
    try { this.setup.set(await this.api.post<Setup>('/auth/mfa/setup')); } finally { this.busy.set(false); }
  }

  async enable() {
    this.busy.set(true); this.error.set('');
    try {
      const r = await this.api.post<Tokens & { recoveryCodes: string[] }>('/auth/mfa/enable', { code: this.code, password: this.password }, { silent: true });
      await this.auth.store(r);
      this.setup.set(null); this.code = ''; this.password = '';
      this.codes.set(r.recoveryCodes);
      this.notify.ok(this.i18n.t('security.enabledOk'));
      await this.load();
    } catch (e) { this.error.set(apiMessage(e)); }
    finally { this.busy.set(false); }
  }

  async confirmAction() {
    this.busy.set(true); this.error.set('');
    try {
      if (this.action() === 'disable') {
        await this.api.post('/auth/mfa/disable', { password: this.password, code: this.code }, { silent: true });
        this.notify.ok(this.i18n.t('security.disabledOk'));
        await this.auth.logout(false);
      } else {
        const r = await this.api.post<{ recoveryCodes: string[] }>('/auth/mfa/recovery-codes', { password: this.password, code: this.code }, { silent: true });
        this.action.set(null); this.codes.set(r.recoveryCodes); await this.load();
      }
      this.code = ''; this.password = '';
    } catch (e) { this.error.set(apiMessage(e)); }
    finally { this.busy.set(false); }
  }

  async copy(text: string) { await navigator.clipboard.writeText(text); this.notify.ok(this.i18n.t('security.copied')); }

  printCodes() {
    const w = window.open('', '_blank', 'width=480,height=600');
    if (!w) return;
    w.document.write(`<html><head><title>Codes de secours</title></head><body style="font-family:sans-serif;padding:24px"><h2>${this.i18n.t('app.name')}</h2><p>${this.auth.me()?.email}</p><h3>${this.i18n.t('security.codesTitle')}</h3><pre style="font-size:18px;line-height:1.8">${(this.codes() ?? []).join('\n')}</pre><p style="font-size:12px">${this.i18n.t('security.codesHelp')}</p></body></html>`);
    w.document.close(); w.print();
  }
}
