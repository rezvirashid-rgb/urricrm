// On a phone each table row is shown as a card, so every cell needs to know its column's name.
// Also lets the keyboard reach a table that scrolls.
function mark() {
  // whatever can be dragged can also be reached and moved with the keyboard (drag.js)
  for (const el of document.querySelectorAll('[draggable="true"]:not([aria-keyshortcuts])')) { if (el.tabIndex < 0) el.tabIndex = 0; el.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight'); }
  for (const t of document.querySelectorAll('.tw:not(.gridcal) table')) {
    const names = [...t.querySelectorAll(':scope > thead tr:last-child > th')].map(h => h.textContent.trim());
    if (!names.length) continue;
    for (const row of t.querySelectorAll(':scope > tbody > tr, :scope > tfoot > tr')) [...row.children].forEach((c, i) => { const n = names[i] || ''; if (c.dataset.label !== n) c.dataset.label = n; });
    const box = t.parentElement, scrolls = box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1;
    if (scrolls && box.tabIndex !== 0) box.tabIndex = 0;
  }
}
export function watchTables() {
  let due = false;
  new MutationObserver(() => { if (!due) { due = true; requestAnimationFrame(() => { due = false; mark(); }); } }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['draggable'] });
}
