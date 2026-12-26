import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';

const num = (d: unknown) => (d == null ? null : Number(d));

@Injectable()
export class CatalogService {
  constructor(private readonly prisma: PrismaService) {}

  async icd10(q?: string) {
    const term = (q ?? '').trim();
    const rows = await this.prisma.icd10Code.findMany({
      where: {
        isActive: true,
        ...(term
          ? { OR: [{ code: { startsWith: term.toUpperCase() } }, { label: { contains: term, mode: 'insensitive' } }] }
          : {}),
      },
      orderBy: { code: 'asc' },
      take: 30,
    });
    return rows.map((r) => ({ code: r.code, label: r.label, chapter: r.chapter }));
  }

  async drugs(q?: string) {
    const term = (q ?? '').trim();
    const rows = await this.prisma.drug.findMany({
      where: {
        isActive: true,
        ...(term
          ? {
              OR: [
                { name: { contains: term, mode: 'insensitive' } },
                { dci: { contains: term, mode: 'insensitive' } },
                { code: { startsWith: term.toUpperCase() } },
              ],
            }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 30,
    });
    // Stock disponible (tous lots valides, hors réservations) — vue v_drug_stock
    const stock = await this.prisma.$queryRaw<{ drug_id: string; available: number }[]>`
      SELECT drug_id, sum(qty_available)::int AS available FROM v_drug_stock GROUP BY drug_id`;
    const byDrug = new Map(stock.map((s) => [s.drug_id, s.available]));
    return rows.map((d) => ({
      id: d.id,
      code: d.code,
      name: d.name,
      dci: d.dci,
      form: d.form,
      strength: d.strength,
      unit: d.dispensingUnit,
      defaultRoute: d.defaultRoute,
      therapeuticClass: d.therapeuticClass,
      unitPrice: num(d.unitPrice),
      requiresPrescription: d.requiresPrescription,
      available: byDrug.get(d.id) ?? 0,
      inStock: (byDrug.get(d.id) ?? 0) > 0,
    }));
  }

  async labTests() {
    const rows = await this.prisma.labTest.findMany({
      where: { isActive: true, parentTestId: null },
      include: { labTestsAsParentTest: { where: { isActive: true }, orderBy: { displayOrder: 'asc' } } },
      orderBy: [{ category: 'asc' }, { displayOrder: 'asc' }],
    });
    return rows.map((t) => ({
      code: t.code,
      name: t.name,
      category: t.category,
      specimen: t.specimenType,
      unit: t.unit,
      price: num(t.price),
      turnaroundHours: t.turnaroundHours,
      components: t.labTestsAsParentTest.map((c) => ({ code: c.code, name: c.name, unit: c.unit })),
    }));
  }

  async imagingExams() {
    const rows = await this.prisma.imagingExam.findMany({ where: { isActive: true }, orderBy: [{ modality: 'asc' }, { name: 'asc' }] });
    return rows.map((e) => ({
      code: e.code, name: e.name, modality: e.modality, bodyPart: e.bodyPart, price: num(e.price),
      durationMinutes: e.durationMinutes, preparation: e.preparation,
    }));
  }
}
