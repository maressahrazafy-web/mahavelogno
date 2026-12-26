/** Types renvoyés par l'API pour les consultations, ordonnances et examens. */
export interface PatientRef { id: string; patientNo: string; name: string; age: number; sex?: string }
export interface ConsultRow {
  id: string; startedAt: string; closedAt: string | null; status: string; type: string; reason: string | null;
  patient: PatientRef; doctor: string; primaryDiagnosis: { code: string; label: string } | null;
}
export interface Vitals {
  id: string; measuredAt: string; systolicBp: number | null; diastolicBp: number | null; heartRate: number | null; respRate: number | null;
  temperatureC: number | null; spo2: number | null; weightKg: number | null; heightCm: number | null; bmi: number | null; glycemiaGL: number | null; painScore: number | null;
}
export interface Diagnosis { id: string; code: string; label: string; detail: string | null; isPrimary: boolean; certainty: string }
export interface RxLine {
  id: string; drug: { id: string; code: string; name: string; dci?: string }; dose: string; route: string; frequency: string;
  timesPerDay: number | null; durationDays: number | null; quantity: number; quantityDispensed?: number; instructions: string | null; isPrn?: boolean; isSubstitutable?: boolean;
}
export interface Prescription { id: string; prescriptionNo: string; status: string; statusLabel: string; issuedAt: string; validUntil: string | null; notes: string | null; lines: RxLine[] }
export interface Certificate { id: string; certificateNo?: string; certificateType: string; type?: string; restDays: number | null; validFrom: string | null; issuedAt?: string; createdAt?: string; content?: string | null }
export interface OrderRef {
  id: string; requestNo: string; status: string; priority: string; requestedAt?: string; clinicalInfo?: string | null;
  tests?: (string | { code: string; name: string })[]; exam?: { code: string; name: string } | string; report?: { conclusion?: string | null; isFinal?: boolean } | null;
}
export interface Addendum { id: string; content: string; author?: string; createdAt: string }
export interface Consultation {
  id: string; status: string; type: string; startedAt: string; closedAt: string | null; canEdit: boolean;
  patient: PatientRef & { bloodGroup: string | null; allergies: { substance?: string; allergen?: string; severity: string; reaction?: string | null }[] };
  doctor: { id: string; name: string; specialty: string | null }; queueTicket: { id: string; ticketNo: string; status: string } | null; appointmentId: string | null;
  reason: string | null; historyOfIllness: string | null; clinicalExam: string | null; structuredExam: unknown; observations: string | null; conclusion: string | null; followUpDate: string | null;
  vitals: Vitals[]; diagnoses: Diagnosis[]; prescriptions: Prescription[]; certificates: Certificate[]; labRequests: OrderRef[]; imagingRequests: OrderRef[]; addenda: Addendum[];
}
export interface Icd { code: string; label: string; chapter: string }
export interface Drug {
  id: string; code: string; name: string; dci: string; form: string; strength: string; unit: string; defaultRoute: string;
  therapeuticClass: string | null; unitPrice: number; requiresPrescription: boolean; available: number; inStock: boolean;
}
export interface LabTest { code: string; name: string; category: string; specimen: string; unit: string | null; price: number; turnaroundHours: number }
export interface ImagingExam { code: string; name: string; modality: string; bodyPart: string | null; price: number; durationMinutes: number; preparation: string | null }
export interface RxAlert { level: 'blocking' | 'warning' | 'info'; type: string; drugIds: string[]; message: string; severity?: string; recommendation?: string | null }

export const CONSULT_TYPES = ['first_visit', 'follow_up', 'emergency', 'chronic_follow_up', 'teleconsultation'] as const;
export const CERTAINTIES = ['suspected', 'probable', 'confirmed', 'ruled_out'] as const;
export const CERT_TYPES = ['medical', 'sick_leave', 'fitness', 'school', 'sport', 'other'] as const;
export const ROUTES = ['oral', 'iv', 'im', 'sc', 'topical', 'inhaled', 'rectal', 'vaginal', 'ophthalmic', 'otic', 'nasal', 'sublingual', 'other'] as const;
export const PRIORITIES = ['routine', 'urgent', 'stat'] as const;
