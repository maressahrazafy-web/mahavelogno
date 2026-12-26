import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import type { Drug } from '../generated/prisma/client.js';

export type AlertLevel = 'blocking' | 'warning' | 'info';

export interface PrescriptionAlert {
  level: AlertLevel;
  type: 'allergy' | 'interaction' | 'duplicate_therapy' | 'out_of_stock';
  drugIds: string[];
  message: string;
  severity?: string;
  recommendation?: string | null;
}

const SEVERITY_FR: Record<string, string> = {
  minor: 'mineure', moderate: 'modérée', major: 'majeure', contraindicated: 'contre-indication',
};

/** Sans accents, minuscules : « Ibuprofène » -> « ibuprofene ». */
const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

/** Substances d'une DCI composée : « fer/acide folique » -> [« fer/acide folique », « fer », « acide folique »]. */
function substances(dci: string): string[] {
  const parts = dci.split(/[/+,]/).map(norm).filter(Boolean);
  return [...new Set([norm(dci), ...parts])];
}

/**
 * Contrôles de sécurité d'une ordonnance :
 *  - ALLERGIE : la substance d'un médicament (ou sa classe : « pénicilline ») figure
 *    dans les allergies actives du patient -> alerte BLOQUANTE ;
 *  - INTERACTION entre les médicaments prescrits, et avec les traitements en cours
 *    du patient : contre-indication -> BLOQUANTE ; majeure / modérée / mineure -> avertissement ;
 *  - même substance prescrite deux fois -> avertissement ;
 *  - médicament absent du stock de la clinique -> information.
 * Une alerte bloquante n'empêche pas de prescrire, mais exige une justification écrite (tracée).
 */
@Injectable()
export class PrescriptionSafetyService {
  constructor(private readonly prisma: PrismaService) {}

  async check(patientId: string, drugs: Drug[], excludePrescriptionId?: string): Promise<PrescriptionAlert[]> {
    const alerts: PrescriptionAlert[] = [];

    // 1. Allergies médicamenteuses actives
    const allergies = await this.prisma.allergy.findMany({ where: { patientId, isActive: true, allergenType: 'drug' } });
    for (const d of drugs) {
      const subs = substances(d.dci);
      const cls = norm(d.therapeuticClass ?? '');
      for (const a of allergies) {
        const allergen = norm(a.substance);
        const stem = allergen.replace(/s$/, '');
        if (subs.includes(allergen) || (stem.length >= 5 && cls.includes(stem))) {
          alerts.push({
            level: 'blocking', type: 'allergy', drugIds: [d.id], severity: a.severity,
            message: `ALLERGIE : le patient est allergique à « ${a.substance} » (${a.reaction ?? 'réaction non précisée'}). ${d.name} contient ${d.dci}.`,
          });
        }
      }
    }

    // 2. Traitements en cours (autres ordonnances actives)
    const current = await this.prisma.prescriptionLine.findMany({
      where: {
        prescription: {
          patientId, status: { in: ['active', 'partially_dispensed'] },
          OR: [{ validUntil: null }, { validUntil: { gte: new Date() } }],
          ...(excludePrescriptionId ? { id: { not: excludePrescriptionId } } : {}),
        },
      },
      include: { drug: true, prescription: { select: { prescriptionNo: true } } },
    });
    const currentDrugs = current.map((l) => ({ drug: l.drug, source: `traitement en cours (${l.prescription.prescriptionNo})` }));

    // 3. Interactions (table drug_interactions, par substance)
    const allSubs = [...new Set([...drugs, ...currentDrugs.map((c) => c.drug)].flatMap((d) => substances(d.dci)))];
    const interactions = (await this.prisma.drugInteraction.findMany()).filter(
      (i) => allSubs.includes(norm(i.dciA)) && allSubs.includes(norm(i.dciB)),
    );
    const pairs: { a: Drug; b: Drug; source: string | null }[] = [];
    for (let i = 0; i < drugs.length; i++) for (let j = i + 1; j < drugs.length; j++) pairs.push({ a: drugs[i], b: drugs[j], source: null });
    for (const d of drugs) for (const c of currentDrugs) pairs.push({ a: d, b: c.drug, source: c.source });

    for (const { a, b, source } of pairs) {
      if (a.id === b.id) continue;
      const sa = substances(a.dci);
      const sb = substances(b.dci);
      for (const i of interactions) {
        const x = norm(i.dciA);
        const y = norm(i.dciB);
        if ((sa.includes(x) && sb.includes(y)) || (sa.includes(y) && sb.includes(x))) {
          alerts.push({
            level: i.severity === 'contraindicated' ? 'blocking' : 'warning',
            type: 'interaction', drugIds: [a.id, b.id], severity: i.severity,
            message: `Interaction ${SEVERITY_FR[i.severity]} : ${a.name} + ${b.name}${source ? ` (${source})` : ''}. ${i.description}`,
            recommendation: i.recommendation,
          });
        }
      }
      // Même substance (doublon thérapeutique)
      if (sa.some((s) => s.length > 3 && sb.includes(s) && !s.includes('/'))) {
        alerts.push({
          level: 'warning', type: 'duplicate_therapy', drugIds: [a.id, b.id],
          message: `Même substance prescrite deux fois : ${a.name} et ${b.name}${source ? ` (${source})` : ''}`,
        });
      }
    }

    // 4. Disponibilité dans la pharmacie de la clinique
    if (drugs.length) {
      const stock = await this.prisma.$queryRaw<{ drug_id: string; available: number }[]>`
        SELECT drug_id, sum(qty_available)::int AS available FROM v_drug_stock GROUP BY drug_id`;
      const byDrug = new Map(stock.map((s) => [s.drug_id, s.available]));
      for (const d of drugs) {
        if ((byDrug.get(d.id) ?? 0) <= 0) {
          alerts.push({ level: 'info', type: 'out_of_stock', drugIds: [d.id], message: `${d.name} n'est pas disponible à la pharmacie de la clinique` });
        }
      }
    }

    const order: Record<AlertLevel, number> = { blocking: 0, warning: 1, info: 2 };
    return alerts.sort((x, y) => order[x.level] - order[y.level]);
  }
}
