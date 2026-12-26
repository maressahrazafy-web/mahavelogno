export interface PatientRow { id: string; patientNo: string; lastName: string; firstName: string; dob: string; age: number; sex: string; phone: string | null; fokontany: string | null; insurer: string | null }
export interface Contact { id?: string; fullName: string; relationship: string; phone: string; isLegalGuardian: boolean; isEmergency?: boolean }
export interface Patient {
  id: string; patientNo: string; lastName: string; firstName: string; birthName: string | null; dob: string; dobIsEstimated: boolean; age: number; sex: 'M' | 'F' | 'O';
  nationalId: string | null; phone: string | null; phoneAlt: string | null; email: string | null; address: string | null; fokontany: string | null; city: string | null;
  region: string | null; occupation: string | null; maritalStatus: string | null; preferredLanguage: 'fr' | 'mg'; bloodGroup: string | null; isDeceased: boolean;
  createdAt: string; contacts: Contact[];
  insurances: { id: string; insurer: string; insurerType: string; policyNo: string; coveragePct: number; validFrom: string; validTo: string | null; isActive: boolean }[];
  consents: { dataProcessing: boolean; sms: boolean };
}
export const BLOOD: Record<string, string> = { A_pos: 'A+', A_neg: 'A−', B_pos: 'B+', B_neg: 'B−', AB_pos: 'AB+', AB_neg: 'AB−', O_pos: 'O+', O_neg: 'O−' };
/** Date du calendrier -> AAAA-MM-JJ (sans décalage horaire). */
export const isoDay = (d: Date | null | undefined) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` : undefined);
export const fromIso = (s: string | null | undefined) => (s ? new Date(`${s}T12:00:00`) : null);
