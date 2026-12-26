import { Injectable, Logger } from '@nestjs/common';
import type { Tx } from '../prisma/prisma.service.js';
import { localDate, localTime } from '../common/time.js';
import { contactAllowed, type ConsentRow } from './consent.js';
import { fill } from './templates.js';

interface PatientForMessage {
  id: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  email: string | null;
  preferredLanguage: string;
  patientContacts: { phone: string; isLegalGuardian: boolean }[];
  patientConsents: ConsentRow[];
}

interface AppointmentForSms {
  id: string;
  slotStart: Date;
  patient: PatientForMessage;
  staff: { lastName: string; title: string | null };
}

type Channel = 'sms' | 'email';

/**
 * Prépare les messages aux patients (table `notifications`, statut « queued »).
 * L'envoi est fait par DispatcherService (SMS, e-mail ; simulation par défaut).
 *
 * Règles :
 *  - SMS : sauf refus ou retrait du patient ; e-mail : seulement avec son accord ;
 *  - jamais de contenu médical : seulement « vos résultats sont disponibles ».
 */
@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  /** Confirmation immédiate + rappel 24 h avant, par SMS et (si accord) par e-mail. */
  async queueAppointmentSms(tx: Tx, a: AppointmentForSms, withConfirmation = true): Promise<number> {
    const vars = {
      'appointment.date': `${localDate(a.slotStart).slice(8, 10)}/${localDate(a.slotStart).slice(5, 7)}`,
      'appointment.time': localTime(a.slotStart),
      'doctor.name': `${a.staff.title ?? 'Dr'} ${a.staff.lastName}`,
    };
    const jobs: { code: string; at: Date }[] = [];
    if (withConfirmation) jobs.push({ code: 'APPT_CONFIRMATION', at: new Date() });
    const reminderAt = new Date(a.slotStart.getTime() - 24 * 3_600_000);
    if (reminderAt > new Date()) jobs.push({ code: 'APPT_REMINDER_24H', at: reminderAt });

    let count = 0;
    for (const job of jobs) {
      count += await this.queueFor(tx, a.patient, job.code, vars, { type: 'appointment', id: a.id }, { at: job.at });
    }
    return count;
  }

  /**
   * Message au patient à partir d'un modèle (langue du patient, sinon français) :
   * SMS si autorisé, e-mail en plus si le patient l'a accepté.
   * « once » : un seul message de ce modèle par document et par canal.
   */
  async queuePatientSms(
    tx: Tx,
    patientId: string,
    code: string,
    vars: Record<string, string>,
    related: { type: string; id: string },
    opts: { once?: boolean; at?: Date } = {},
  ): Promise<boolean> {
    const p = await this.loadPatient(tx, patientId);
    if (!p) return false;
    return (await this.queueFor(tx, p, code, vars, related, opts)) > 0;
  }

  /** Reçu de paiement par e-mail (PDF joint à l'envoi), si le patient a accepté les e-mails. */
  async queuePaymentReceipt(tx: Tx, d: { paymentId: string; patientId: string; amount: number; receiptNo: string; invoiceNo: string }): Promise<boolean> {
    const p = await this.loadPatient(tx, d.patientId);
    if (!p) return false;
    const vars = {
      'payment.amount': Math.round(d.amount).toLocaleString('fr-FR').replace(/[\u202f\u00a0]/g, ' '),
      'payment.receipt_no': d.receiptNo, 'invoice.no': d.invoiceNo,
    };
    return (await this.queueFor(tx, p, 'PAYMENT_RECEIPT', vars, { type: 'payment', id: d.paymentId }, { channels: ['email'], once: true })) > 0;
  }

  /**
   * Message interne à un membre du personnel (affiché dans l'application,
   * GET /notifications/mine). Sans compte utilisateur, rien n'est créé.
   */
  async notifyStaff(
    tx: Tx,
    staffId: string,
    subject: string,
    body: string,
    related: { type: string; id: string; patientId?: string },
  ): Promise<boolean> {
    const staff = await tx.staff.findUnique({ where: { id: staffId }, include: { user: true } });
    if (!staff?.user) return false;
    await tx.notification.create({
      data: {
        channel: 'in_app', userId: staff.user.id, patientId: related.patientId, recipient: staff.user.email,
        subject, body, relatedType: related.type, relatedId: related.id, status: 'sent', sentAt: new Date(),
      },
    });
    return true;
  }

  /** Annule les messages encore en attente pour un rendez-vous (annulation, report). */
  async cancelForAppointment(tx: Tx, appointmentId: string): Promise<void> {
    await tx.notification.updateMany({
      where: { relatedType: 'appointment', relatedId: appointmentId, status: 'queued' },
      data: { status: 'cancelled', errorMessage: 'Rendez-vous annulé ou reporté' },
    });
  }

  // ------------------------------------------------------------------

  private loadPatient(tx: Tx, patientId: string) {
    return tx.patient.findUnique({
      where: { id: patientId },
      include: { patientContacts: true, patientConsents: { orderBy: { collectedAt: 'desc' } } },
    });
  }

  private async queueFor(
    tx: Tx,
    p: PatientForMessage,
    code: string,
    vars: Record<string, string>,
    related: { type: string; id: string },
    opts: { once?: boolean; at?: Date; channels?: Channel[] } = {},
  ): Promise<number> {
    const facility = await tx.facility.findFirst({ where: { isActive: true }, select: { phone: true } });
    const allVars = { 'patient.name': `${p.firstName} ${p.lastName}`, 'clinic.phone': facility?.phone ?? '', ...vars };
    const lang = p.preferredLanguage === 'mg' ? 'mg' : 'fr';
    let count = 0;
    for (const channel of opts.channels ?? (['sms', 'email'] as Channel[])) {
      if (!contactAllowed(p.patientConsents, channel)) continue;
      const recipient = channel === 'sms'
        ? (p.phone ?? p.patientContacts.find((c) => c.isLegalGuardian)?.phone ?? p.patientContacts[0]?.phone)
        : p.email;
      if (!recipient) continue;
      if (opts.once) {
        const already = await tx.notification.findFirst({
          where: { templateCode: code, channel, relatedType: related.type, relatedId: related.id, status: { not: 'cancelled' } },
        });
        if (already) continue;
      }
      const tpl =
        (await tx.notificationTemplate.findFirst({ where: { code, channel, language: lang, isActive: true } })) ??
        (await tx.notificationTemplate.findFirst({ where: { code, channel, language: 'fr', isActive: true } }));
      if (!tpl) {
        if (channel === 'sms') this.logger.warn(`Modèle ${code} (${channel}) introuvable`);
        continue;
      }
      let body = fill(tpl.body, allVars);
      body = channel === 'sms' ? body.replace(/\s+/g, ' ').trim() : body.replace(/[ \t]+\n/g, '\n').trim();
      await tx.notification.create({
        data: {
          channel, templateCode: code, patientId: p.id, recipient, subject: tpl.subject ? fill(tpl.subject, allVars) : null, body,
          relatedType: related.type, relatedId: related.id, status: 'queued', scheduledAt: opts.at ?? new Date(),
        },
      });
      count++;
    }
    return count;
  }
}
