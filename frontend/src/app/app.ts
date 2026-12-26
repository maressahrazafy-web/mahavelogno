import { Component, afterNextRender } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { Toast } from 'primeng/toast';
import { ConfirmDialog } from 'primeng/confirmdialog';
import { startResponsiveTables } from './core/responsive-tables';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, Toast, ConfirmDialog],
  template: `<router-outlet /><p-toast position="top-right" [breakpoints]="{ '640px': { width: 'calc(100vw - 24px)', right: '12px', left: '12px' } }" /><p-confirmdialog [style]="{ width: 'min(440px, 94vw)' }" />`,
})
export class App {
  constructor() {
    // libellés de colonnes pour l'affichage des tableaux en fiches sur téléphone
    afterNextRender(() => startResponsiveTables());
  }
}
