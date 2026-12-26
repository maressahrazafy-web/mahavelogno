import { Injectable, signal } from '@angular/core';

/** Patient en cours de prise en charge : accès rapide depuis la barre du haut (CDC § 11.2). */
@Injectable({ providedIn: 'root' })
export class CurrentPatient {
  readonly value = signal<{ id: string; name: string; patientNo: string } | null>(JSON.parse(sessionStorage.getItem('mhv.cp') ?? 'null'));
  set(p: { id: string; name: string; patientNo: string } | null) { this.value.set(p); sessionStorage.setItem('mhv.cp', JSON.stringify(p)); }
}
