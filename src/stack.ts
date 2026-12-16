// Etichette di colonna per le tabelle impilate su telefono (classe .stack).
new MutationObserver(() => {
  for (const c of document.querySelectorAll<HTMLTableCellElement>(".stack td:not([data-l])")) {
    let i = 0;
    let p: Element | null = c;
    while ((p = p.previousElementSibling)) i += (p as HTMLTableCellElement).colSpan;
    c.dataset.l = c.closest("table")?.rows[0]?.cells[i]?.textContent ?? "";
  }
}).observe(document, { childList: true, subtree: true });
export {};
