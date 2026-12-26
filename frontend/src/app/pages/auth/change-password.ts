import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { Button } from 'primeng/button';
import { Password } from 'primeng/password';
import { Message } from 'primeng/message';
import { Api, apiMessage } from '../../core/api';
import { AuthService, type Tokens } from '../../core/auth.service';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';

const RULE = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{10,128}$/;

@Component({
  selector: 'app-change-password',
  imports: [FormsModule, Button, Password, Message, TPipe],
  styleUrl: './auth-layout.scss',
  template: `
  <div class="panel" style="min-height: 100vh">
    <div class="box card" style="padding: 32px">
      <h2>{{ 'auth.changeTitle' | t }}</h2>
      <p class="sub">{{ 'auth.changeHelp' | t }}</p>
      @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
      <form (ngSubmit)="submit()">
        <div class="field"><label>{{ 'auth.currentPassword' | t }}</label>
          <p-password name="cur" [(ngModel)]="current" [feedback]="false" [toggleMask]="true" autocomplete="current-password" /></div>
        <div class="field"><label>{{ 'auth.newPassword' | t }}</label>
          <p-password name="nw" [(ngModel)]="next" [toggleMask]="true" autocomplete="new-password" />
          <span class="hint">{{ 'auth.passwordRule' | t }}</span></div>
        <div class="field"><label>{{ 'auth.confirmPassword' | t }}</label>
          <p-password name="cf" [(ngModel)]="confirm" [feedback]="false" [toggleMask]="true" autocomplete="new-password" />
          @if (confirm && confirm !== next) { <span class="hint" style="color: var(--danger)">{{ 'auth.passwordMismatch' | t }}</span> }</div>
        <p-button type="submit" [label]="'common.save' | t" icon="pi pi-check" [loading]="busy()" [disabled]="!current || !valid()" />
        <button type="button" class="link" (click)="auth.logout()">{{ 'auth.logout' | t }}</button>
      </form>
    </div>
  </div>`,
})
export class ChangePassword {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  current = ''; next = ''; confirm = '';
  readonly busy = signal(false);
  readonly error = signal('');
  valid() { return RULE.test(this.next) && this.next === this.confirm; }

  async submit() {
    this.busy.set(true); this.error.set('');
    try {
      const t = await this.api.post<Tokens>('/auth/change-password', { currentPassword: this.current, newPassword: this.next }, { silent: true });
      await this.auth.store(t);
      this.notify.ok(this.i18n.t('auth.passwordChanged'));
      await this.router.navigateByUrl(t.mfaSetupRequired ? '/account/security?required=1' : '/');
    } catch (e) { this.error.set(apiMessage(e)); }
    finally { this.busy.set(false); }
  }
}
