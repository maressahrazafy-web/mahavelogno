import { Component } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Button } from 'primeng/button';
import { TPipe } from '../core/i18n.service';

@Component({
  selector: 'app-forbidden',
  imports: [RouterLink, Button, TPipe],
  template: `<div class="page"><div class="card empty" style="max-width: 520px; margin: 8vh auto"><i class="pi pi-lock"></i><h2>{{ 'errors.forbidden' | t }}</h2><p>{{ 'errors.forbiddenHelp' | t }}</p><p-button [label]="'errors.goHome' | t" routerLink="/" /></div></div>`,
})
export class Forbidden {}

@Component({
  selector: 'app-not-found',
  imports: [RouterLink, Button, TPipe],
  template: `<div class="page"><div class="card empty" style="max-width: 520px; margin: 8vh auto"><i class="pi pi-compass"></i><h2>{{ 'errors.notFound' | t }}</h2><p-button [label]="'errors.goHome' | t" routerLink="/" /></div></div>`,
})
export class NotFound {}
