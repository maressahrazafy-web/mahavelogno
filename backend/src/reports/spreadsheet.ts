import ExcelJS from 'exceljs';

export type Kind = 'text' | 'int' | 'money' | 'pct' | 'number';
export interface Col { key: string; header: string; width?: number; kind?: Kind }
export interface Sheet { name: string; columns: Col[]; rows: Record<string, unknown>[] }

/** Classeur Excel : titre, en-tête coloré et figé, filtres, formats (Ariary, entiers, %). */
export async function toXlsx(sheets: Sheet[], title: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Centre Médical Mahavelogno';
  wb.created = new Date();
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name.slice(0, 31));
    ws.addRow([`Centre Médical Mahavelogno — ${title}`]).font = { bold: true, size: 12 };
    ws.addRow([]);
    const head = ws.addRow(s.columns.map((c) => c.header));
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.eachCell((cell) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1F5F8B' } }; cell.alignment = { vertical: 'middle', wrapText: true }; });
    for (const r of s.rows) ws.addRow(s.columns.map((c) => r[c.key] ?? null));
    s.columns.forEach((c, i) => {
      const col = ws.getColumn(i + 1);
      col.width = c.width ?? (c.kind === 'money' ? 14 : 12);
      if (c.kind === 'money') col.numFmt = '#,##0" Ar"';
      else if (c.kind === 'int') col.numFmt = '#,##0';
      else if (c.kind === 'pct') col.numFmt = '0.0';
      else if (c.kind === 'number') col.numFmt = '#,##0.0';
    });
    ws.views = [{ state: 'frozen', ySplit: 3 }];
    if (s.rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: s.columns.length } };
    if (!s.rows.length) ws.addRow(['Aucune donnée sur la période']).font = { italic: true };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** CSV pour Excel en français : séparateur « ; », virgule décimale, UTF-8 avec BOM, sans formule injectée. */
export function toCsv(s: Sheet): Buffer {
  const cell = (v: unknown, kind?: Kind) => {
    if (v == null) return '';
    let t = typeof v === 'number' && kind && kind !== 'text' ? String(v).replace('.', ',') : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@]/.test(t) && typeof v !== 'number') t = `'${t}`;
    return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const lines = [s.columns.map((c) => cell(c.header)).join(';'), ...s.rows.map((r) => s.columns.map((c) => cell(r[c.key], c.kind)).join(';'))];
  return Buffer.from(`\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');
}
