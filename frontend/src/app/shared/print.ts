import { Injectable, inject } from '@angular/core';
import { Api } from '../core/api';
import { I18n } from '../core/i18n.service';
import { Notify } from '../core/notify.service';

export type PrintKind = 'prescription' | 'certificate' | 'lab-results' | 'imaging-report' | 'discharge-letter' | 'invoice' | 'receipt' | 'purchase-order';

/** Impression des documents officiels : le PDF produit par l'API s'ouvre dans un nouvel onglet. */
@Injectable({ providedIn: 'root' })
export class Printer {
  private readonly api = inject(Api);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  async open(kind: PrintKind, id: string) {
    // L'onglet est ouvert tout de suite (sinon le navigateur le bloque après l'attente du PDF).
    const w = window.open('', '_blank');
    if (w) w.document.write(`<p style="font-family:sans-serif;color:#555;padding:24px">${this.i18n.t('print.opening')}</p>`);
    try {
      const { blob, name } = await this.api.file(`/documents/print/${kind}/${id}`);
      const url = URL.createObjectURL(blob);
      if (w) w.location.href = url;
      else {
        this.notify.warn(this.i18n.t('print.blocked'));
        const a = document.createElement('a'); a.href = url; a.download = name; a.click();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e) {
      w?.close();
      throw e;
    }
  }
}
