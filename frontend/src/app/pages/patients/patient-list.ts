import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { LowerCasePipe } from '@angular/common';
import { Router, RouterLink } from '@angular/router';
import { TableModule, type TableLazyLoadEvent } from 'primeng/table';
import { Button } from 'primeng/button';
import { InputText } from 'primeng/inputtext';
import { IconField } from 'primeng/iconfield';
import { InputIcon } from 'primeng/inputicon';
import { Tag } from 'primeng/tag';
import { Api, type Page } from '../../core/api';
import { AuthService } from '../../core/auth.service';
import { TPipe } from '../../core/i18n.service';
import { FORMAT_PIPES } from '../../core/format';
import type { PatientRow } from './models';

@Component({
  selector: 'app-patient-list',
  imports: [FormsModule, LowerCasePipe, RouterLink, TableModule, Button, InputText, IconField, InputIcon, Tag, TPipe, ...FORMAT_PIPES],
  template: `
  <div class="page">
    <div class="page-head">
      <div><h1>{{ 'patient.title' | t }}</h1><div class="sub">{{ total() }} {{ 'patient.title' | t | lowercase }}</div></div>
      @if (auth.can('patients:create')) { <p-button [label]="'patient.new' | t" icon="pi pi-user-plus" routerLink="/patients/new" /> }
    </div>
    <div class="card flush">
      <div style="padding: 16px">
        <p-iconfield style="max-width: 560px; display: block">
          <p-inputicon styleClass="pi pi-search" />
          <input pInputText [(ngModel)]="q" (ngModelChange)="search()" [placeholder]="'patient.search' | t" style="width: 100%" autofocus />
        </p-iconfield>
      </div>
      <p-table [value]="rows()" [lazy]="true" (onLazyLoad)="load($event)" [paginator]="true" [rows]="20" [totalRecords]="total()" [loading]="loading()"
               [rowsPerPageOptions]="[20, 50, 100]" dataKey="id" [first]="first()">
        <ng-template #header>
          <tr><th>{{ 'patient.patientNo' | t }}</th><th>{{ 'patient.lastName' | t }}</th><th>{{ 'patient.age' | t }}</th><th>{{ 'patient.phone' | t }}</th><th>{{ 'patient.fokontany' | t }}</th><th>{{ 'patient.insurer' | t }}</th></tr>
        </ng-template>
        <ng-template #body let-p>
          <tr class="clickable" (click)="open(p)">
            <td class="mono muted">{{ p.patientNo }}</td>
            <td><div class="row"><span class="avatar-initials" style="width: 34px; height: 34px; border-radius: 10px; font-size: 12px">{{ p.lastName[0] }}{{ p.firstName[0] }}</span>
              <div><b>{{ p.lastName }}</b> {{ p.firstName }}</div></div></td>
            <td>{{ p.age }} {{ 'common.years' | t }} · {{ p.sex === 'F' ? ('common.female' | t) : p.sex === 'M' ? ('common.male' | t) : ('common.other' | t) }}</td>
            <td class="mono">{{ p.phone | phone }}</td>
            <td>{{ p.fokontany ?? '—' }}</td>
            <td>@if (p.insurer) { <p-tag severity="info" [value]="p.insurer" /> } @else { <span class="muted">—</span> }</td>
          </tr>
        </ng-template>
        <ng-template #emptymessage><tr><td colspan="6"><div class="empty"><i class="pi pi-users"></i>{{ 'common.noResult' | t }}</div></td></tr></ng-template>
      </p-table>
    </div>
  </div>`,
})
export class PatientList {
  readonly auth = inject(AuthService);
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  q = '';
  readonly rows = signal<PatientRow[]>([]);
  readonly total = signal(0);
  readonly loading = signal(false);
  readonly first = signal(0);
  private last: TableLazyLoadEvent = { first: 0, rows: 20 };
  private timer?: ReturnType<typeof setTimeout>;

  search() { clearTimeout(this.timer); this.timer = setTimeout(() => { this.first.set(0); void this.load({ ...this.last, first: 0 }); }, 250); }

  async load(e: TableLazyLoadEvent) {
    this.last = e;
    const size = e.rows ?? 20;
    this.loading.set(true);
    try {
      const r = await this.api.get<Page<PatientRow>>('/patients', { q: this.q.trim(), page: Math.floor((e.first ?? 0) / size) + 1, pageSize: size });
      this.rows.set(r.data); this.total.set(r.meta.total);
    } finally { this.loading.set(false); }
  }

  open(p: PatientRow) { void this.router.navigate(['/patients', p.id]); }
}
