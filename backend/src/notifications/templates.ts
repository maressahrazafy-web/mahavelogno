/** Variables autorisées dans chaque modèle de message (contrôle à l'enregistrement). */
export const TEMPLATE_VARS: Record<string, string[]> = {
  APPT_CONFIRMATION: ['patient.name', 'appointment.date', 'appointment.time', 'doctor.name', 'clinic.phone'],
  APPT_REMINDER_24H: ['patient.name', 'appointment.date', 'appointment.time', 'doctor.name', 'clinic.phone'],
  IMG_APPOINTMENT: ['patient.name', 'exam.name', 'exam.date', 'exam.time', 'exam.preparation', 'clinic.phone'],
  IMG_RESULT_READY: ['patient.name', 'exam.name', 'clinic.phone'],
  LAB_RESULT_READY: ['patient.name', 'request.no', 'clinic.phone'],
  PAYMENT_RECEIPT: ['patient.name', 'payment.amount', 'payment.receipt_no', 'invoice.no', 'clinic.phone'],
  PURCHASE_ORDER: ['order.no', 'order.lines', 'order.total', 'order.expected', 'clinic.phone'],
};

/** Valeurs d'exemple pour l'aperçu. */
export const SAMPLE_VARS: Record<string, string> = {
  'patient.name': 'Hery Nirina RAZAFY', 'appointment.date': '14/01', 'appointment.time': '09:30', 'doctor.name': 'Dr RAKOTOMALALA',
  'clinic.phone': '+261 20 22 000 00', 'exam.name': 'Échographie abdominale', 'exam.date': '15/01/2027', 'exam.time': '08:00',
  'exam.preparation': 'Venir à jeun depuis 6 heures.', 'request.no': 'LAB-2027-000123', 'payment.amount': '27 840',
  'payment.receipt_no': 'REC-2027-000456', 'invoice.no': 'FAC-2027-000789',
  'order.no': 'CMD-2027-000012', 'order.lines': '3', 'order.total': '855 000', 'order.expected': '20/01/2027',
};

export const usedVars = (text: string) => [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]);

export function fill(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, k: string) => vars[k] ?? '');
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Mise en page HTML sobre d'un e-mail écrit en texte. */
export function emailHtml(subject: string, text: string, clinic: { name: string; address?: string | null; phone?: string | null }, professional = false): string {
  const paragraphs = text.trim().split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${esc(subject)}</title></head>
<body style="margin:0;background:#f3f5f7;font-family:Helvetica,Arial,sans-serif;color:#1f2933">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:8px;overflow:hidden">
<tr><td style="background:#1f5f8b;color:#fff;padding:18px 24px;font-size:18px;font-weight:bold">${esc(clinic.name)}</td></tr>
<tr><td style="padding:24px;font-size:15px;line-height:1.5">${paragraphs}</td></tr>
<tr><td style="padding:14px 24px;background:#f8fafc;color:#6b7785;font-size:12px">${esc([clinic.address, clinic.phone].filter(Boolean).join(' · '))}<br>
${professional ? 'Message envoyé par le service pharmacie.' : 'Message automatique : merci de ne pas répondre. Vous recevez cet e-mail car vous avez accepté d\'être contacté par e-mail.'}</td></tr>
</table></td></tr></table></body></html>`;
}
