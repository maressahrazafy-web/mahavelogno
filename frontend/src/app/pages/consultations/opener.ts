import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Api } from '../../core/api';
import { I18n } from '../../core/i18n.service';
import { Notify } from '../../core/notify.service';

/** Ouvre une consultation (depuis la file ou le dossier) ; si une est déjà en cours, la reprend. */
@Injectable({ providedIn: 'root' })
export class ConsultationOpener {
  private readonly api = inject(Api);
  private readonly router = inject(Router);
  private readonly i18n = inject(I18n);
  private readonly notify = inject(Notify);

  async open(patientId: string, queueTicketId?: string, consultationType?: string) {
    try {
      const c = await this.api.post<{ id: string }>('/consultations', { patientId, queueTicketId, consultationType }, { silent: true });
      await this.router.navigate(['/consultations', c.id]);
    } catch (e) {
      const err = (e as { status?: number; error?: { code?: string; consultationId?: string; message?: string | string[] } });
      if (err.status === 409 && err.error?.consultationId) {
        this.notify.info(this.i18n.t('consult.alreadyOpen'));
        await this.router.navigate(['/consultations', err.error.consultationId]);
        return;
      }
      const m = err.error?.message;
      this.notify.error(this.i18n.t('common.error'), Array.isArray(m) ? m.join(' · ') : m);
    }
  }
}
