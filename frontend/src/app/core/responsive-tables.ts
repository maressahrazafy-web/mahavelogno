/**
 * Tableaux lisibles sur téléphone.
 *
 * Sur petit écran, chaque ligne de tableau s'affiche comme une fiche « Libellé : valeur » (voir styles.scss,
 * bloc « Mobile »). Pour cela chaque cellule doit connaître le titre de sa colonne : ce module recopie le texte
 * des en-têtes dans l'attribut data-label des cellules, y compris pour les lignes ajoutées plus tard
 * (pagination, recherche, rafraîchissement). Les tableaux sans en-tête ne sont pas touchés.
 */
export function startResponsiveTables(root: HTMLElement = document.body) {
  let scheduled = false;

  const label = () => {
    scheduled = false;
    for (const table of Array.from(root.querySelectorAll<HTMLTableElement>('table'))) {
      const head = table.tHead?.rows[table.tHead.rows.length - 1];
      if (!head || table.classList.contains('no-stack')) continue;
      // titres par position de colonne (en tenant compte des colspan)
      const titles: string[] = [];
      for (const th of Array.from(head.cells)) {
        const text = (th.textContent ?? '').replace(/\s+/g, ' ').trim();
        for (let k = 0; k < (th.colSpan || 1); k++) titles.push(text);
      }
      table.classList.add('rt');
      for (const body of Array.from(table.tBodies).concat(table.tFoot ? [table.tFoot as unknown as HTMLTableSectionElement] : [])) {
        for (const row of Array.from(body.rows)) {
          let col = 0;
          for (const cell of Array.from(row.cells)) {
            const t = cell.colSpan > 1 ? '' : titles[col] ?? '';
            if (cell.getAttribute('data-label') !== t) cell.setAttribute('data-label', t);
            col += cell.colSpan || 1;
          }
        }
      }
    }
  };

  const schedule = () => { if (!scheduled) { scheduled = true; requestAnimationFrame(label); } };
  new MutationObserver(schedule).observe(root, { childList: true, subtree: true });
  schedule();
}
