import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Button } from 'primeng/button';
import { InputText } from 'primeng/inputtext';
import { Password } from 'primeng/password';
import { InputOtp } from 'primeng/inputotp';
import { Message } from 'primeng/message';
import { AuthService, type MfaChallenge } from '../../core/auth.service';
import { apiMessage } from '../../core/api';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';

@Component({
  selector: 'app-login',
  imports: [FormsModule, Button, InputText, Password, InputOtp, Message, TPipe],
  styleUrl: './auth-layout.scss',
  template: `
  <div class="auth">
    <section class="hero">
      <div class="mark">
        <span><img src="logo-mark.png" alt="" /></span>
        <div><small>Centre Médical</small><b>{{ 'app.short' | t }}</b></div>
      </div>
      <div>
        <h1>{{ i18n.lang() === 'mg' ? 'Fikarakarana tsara kokoa, isan\\'andro.' : 'Des soins mieux coordonnés, chaque jour.' }}</h1>
        <p>{{ i18n.lang() === 'mg' ? 'Marary, fotoana, fitsaboana, fivarotam-panafody ary fandoavam-bola amin\\'ny toerana iray.' : 'Patients, rendez-vous, soins, pharmacie et caisse réunis en un seul endroit.' }}</p>
        <ul>
          <li><i class="pi pi-shield"></i>{{ i18n.lang() === 'mg' ? 'Angona voaaro sy voarakitra' : 'Données protégées et tracées' }}</li>
          <li><i class="pi pi-clock"></i>{{ i18n.lang() === 'mg' ? 'Filaharana sy fotoana mivantana' : 'File d\\'attente et rendez-vous en temps réel' }}</li>
          <li><i class="pi pi-language"></i>{{ i18n.lang() === 'mg' ? 'Amin\\'ny teny frantsay sy malagasy' : 'En français et en malgache' }}</li>
        </ul>
        <p class="motto">« {{ 'app.motto' | t }} »@if (i18n.lang() === 'fr') { <small>{{ 'app.mottoTr' | t }}</small> }</p>
      </div>
      <div class="foot">© Centre Médical Mahavelogno · Antananarivo</div>
    </section>

    <section class="panel">
      <div class="lang-switch">
        <button [class.on]="i18n.lang() === 'fr'" (click)="i18n.set('fr')">FR</button>
        <button [class.on]="i18n.lang() === 'mg'" (click)="i18n.set('mg')">MG</button>
      </div>
      <div class="box">
        <img class="logo-full" src="logo-full.png" [alt]="'app.name' | t" />
        @if (!challenge()) {
          <h2>{{ 'auth.title' | t }}</h2>
          <p class="sub">{{ 'auth.subtitle' | t }}</p>
          @if (expired) { <p-message severity="warn" styleClass="mb">{{ 'auth.sessionExpired' | t }}</p-message> }
          @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
          <form (ngSubmit)="submit()">
            <div class="field"><label for="email">{{ 'auth.email' | t }}</label>
              <input pInputText id="email" name="email" type="email" [(ngModel)]="email" autocomplete="username" required autofocus /></div>
            <div class="field"><label for="pw">{{ 'auth.password' | t }}</label>
              <p-password inputId="pw" name="password" [(ngModel)]="password" [feedback]="false" [toggleMask]="true" autocomplete="current-password" /></div>
            <p-button type="submit" [label]="'auth.login' | t" icon="pi pi-arrow-right" iconPos="right" [loading]="busy()" [disabled]="!email || !password" />
          </form>
        } @else {
          <h2>{{ 'auth.mfaTitle' | t }}</h2>
          <p class="sub">{{ recovery() ? ('auth.recoveryCode' | t) : ('auth.mfaHelp' | t) }}</p>
          @if (error()) { <p-message severity="error">{{ error() }}</p-message> }
          <form (ngSubmit)="verify()">
            @if (!recovery()) {
              <div class="otp"><p-inputotp name="code" [(ngModel)]="code" [length]="6" [integerOnly]="true" (ngModelChange)="autoVerify()" /></div>
            } @else {
              <div class="field"><label>{{ 'auth.recoveryCode' | t }}</label>
                <input pInputText name="rc" [(ngModel)]="recoveryCode" placeholder="XXXX-XXXX" autocomplete="one-time-code" /></div>
            }
            <p-button type="submit" [label]="'auth.verify' | t" icon="pi pi-check" [loading]="busy()" />
            <div class="row wrap" style="justify-content: space-between">
              <button type="button" class="link" (click)="recovery.set(!recovery()); error.set('')">{{ (recovery() ? 'auth.useApp' : 'auth.useRecovery') | t }}</button>
              <button type="button" class="link" (click)="reset()">{{ 'auth.backToLogin' | t }}</button>
            </div>
          </form>
        }
        <div class="secure"><i class="pi pi-lock"></i>{{ 'auth.secureNote' | t }}</div>
      </div>
    </section>
  </div>`,
})
export class Login {
  readonly i18n = inject(I18n);
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly notify = inject(Notify);
  email = '';
  password = '';
  code = '';
  recoveryCode = '';
  readonly busy = signal(false);
  readonly error = signal('');
  readonly challenge = signal<MfaChallenge | null>(null);
  readonly recovery = signal(false);
  readonly expired = this.route.snapshot.queryParamMap.has('expired');

  async submit() {
    this.busy.set(true); this.error.set('');
    try {
      const r = await this.auth.login(this.email.trim(), this.password);
      if ('mfaRequired' in r) { this.challenge.set(r); this.password = ''; }
      else await this.enter();
    } catch (e) { this.error.set(apiMessage(e)); }
    finally { this.busy.set(false); }
  }

  autoVerify() { if (this.code?.length === 6 && !this.busy()) void this.verify(); }

  async verify() {
    const c = this.challenge(); if (!c) return;
    this.busy.set(true); this.error.set('');
    try {
      const r = await this.auth.verifyMfa(c.mfaToken, this.recovery() ? { recoveryCode: this.recoveryCode } : { code: this.code });
      if (r.recoveryCodesRemaining !== undefined) this.notify.warn(this.i18n.t('auth.recoveryLeft', { n: r.recoveryCodesRemaining }));
      await this.enter();
    } catch (e) {
      this.error.set(apiMessage(e)); this.code = '';
      if ((e as { status?: number }).status === 401 && apiMessage(e).includes('5 minutes')) this.reset();
    } finally { this.busy.set(false); }
  }

  reset() { this.challenge.set(null); this.code = ''; this.recoveryCode = ''; this.recovery.set(false); }

  private async enter() {
    const me = this.auth.me();
    if (me?.preferredLanguage && !localStorage.getItem('mhv.lang')) this.i18n.set(me.preferredLanguage);
    const back = this.route.snapshot.queryParamMap.get('returnUrl');
    await this.router.navigateByUrl(me?.mustChangePassword ? '/change-password' : me?.mfaSetupRequired ? '/account/security?required=1' : back || '/');
  }
}
