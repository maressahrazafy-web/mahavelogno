import { Component, inject } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { I18n, TPipe } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';
import { PatientForm } from './patient-form';

@Component({
  selector: 'app-patient-new',
  imports: [PatientForm, RouterLink, Button, TPipe],
  template: `
  <div class="page" style="max-width: 1040px">
    <div class="page-head"><div><a routerLink="/patients" class="small">← {{ 'patient.title' | t }}</a><h1>{{ 'patient.new' | t }}</h1></div></div>
    <div class="card"><app-patient-form (saved)="done($event)"><p-button [label]="'common.cancel' | t" severity="secondary" [text]="true" routerLink="/patients" /></app-patient-form></div>
  </div>`,
})
export class PatientNew {
  private readonly router = inject(Router);
  private readonly notify = inject(Notify);
  private readonly i18n = inject(I18n);
  done(e: { id: string }) { this.notify.ok(this.i18n.t('patient.created')); void this.router.navigate(['/patients', e.id]); }
}
