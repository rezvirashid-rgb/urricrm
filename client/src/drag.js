// Moving things by finger and by keyboard. The screens only describe mouse dragging (draggable, onDragStart,
// onDrop); this plays the same steps for a long press or for Alt with the arrow keys, so each screen works
// three ways without extra code. A place that takes things is marked with data-zone.
const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const fire = (el, type, data) => { const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }); el.dispatchEvent(e); return e; };

// ── Keyboard ────────────────────────────────────────────────────
function neighbour(el, key) {
  const zone = el.closest('[data-zone]'), across = key === 'ArrowLeft' || key === 'ArrowRight', back = key === 'ArrowLeft' || key === 'ArrowUp';
  const step = (list, at, by) => list[at + (back ? -by : by)];
  if (!across) { // up and down: the next thing of the same kind beside it
    let x = el; while ((x = back ? x.previousElementSibling : x.nextElementSibling)) if (x.draggable && x.localName === el.localName && x.className.split(' ')[0] === el.className.split(' ')[0]) return x;
  }
  if (!zone) return null;
  const zones = [...document.querySelectorAll(`[data-zone="${zone.dataset.zone}"]`)];
  return step(zones, zones.indexOf(zone), across ? 1 : Number(zone.dataset.row) || 1);
}
async function byKey(el, key) {
  const to = neighbour(el, key); if (!to) return;
  const data = new DataTransfer();
  fire(el, 'dragstart', data); await frame();
  fire(to, 'dragover', data); fire(to, 'drop', data); fire(el.isConnected ? el : to, 'dragend', data);
  await frame();
  if (el.isConnected) el.focus();
}
document.addEventListener('keydown', e => {
  const el = e.target;
  if (!e.altKey || !e.key.startsWith('Arrow') || !el.draggable || el.localName === 'a' || el.localName === 'img') return;
  e.preventDefault(); byKey(el, e.key);
});

// ── Finger or pen: hold, then move ──────────────────────────────
let touch = null;
function end(drop) {
  const d = touch; touch = null; if (!d) return;
  clearTimeout(d.timer);
  if (!d.data) return;
  if (drop && d.over) fire(d.over, 'drop', d.data);
  fire(d.el, 'dragend', d.data);
  d.ghost.remove();
  // the lift of the finger must not also count as a tap on the thing moved
  const stop = e => { e.stopPropagation(); e.preventDefault(); };
  window.addEventListener('click', stop, true); setTimeout(() => window.removeEventListener('click', stop, true), 50);
}
document.addEventListener('pointerdown', e => {
  if (e.pointerType === 'mouse') return;
  const el = e.target.closest?.('[draggable="true"]'); if (!el) return;
  const d = touch = { el, x: e.clientX, y: e.clientY, id: e.pointerId };
  d.timer = setTimeout(() => {
    d.data = new DataTransfer(); fire(el, 'dragstart', d.data);
    const box = el.getBoundingClientRect(), g = el.cloneNode(true);
    g.className += ' dragghost'; g.removeAttribute('id'); g.setAttribute('aria-hidden', 'true');
    Object.assign(g.style, { width: `${box.width}px`, left: `${box.left}px`, top: `${box.top}px` });
    document.body.append(g); Object.assign(d, { ghost: g, dx: d.x - box.left, dy: d.y - box.top });
    navigator.vibrate?.(15);
  }, 300);
}, true);
document.addEventListener('pointermove', e => { if (touch && !touch.data && e.pointerId === touch.id && Math.hypot(e.clientX - touch.x, e.clientY - touch.y) > 8) end(false); }, true);
// while something is held the page must not scroll under it, so these listen to touches and are not passive
document.addEventListener('touchmove', e => {
  const d = touch; if (!d?.data) return;
  e.preventDefault();
  const { clientX: x, clientY: y } = e.touches[0];
  Object.assign(d.ghost.style, { left: `${x - d.dx}px`, top: `${y - d.dy}px` });
  const over = document.elementFromPoint(x, y);
  if (over && over !== d.over) { if (d.over) d.over.dispatchEvent(new DragEvent('dragleave', { bubbles: true, relatedTarget: over, dataTransfer: d.data })); d.over = over; }
  if (over) fire(over, 'dragover', d.data);
  // near an edge, move the list or board along
  for (let box = over; box; box = box.parentElement) {
    const r = box.getBoundingClientRect();
    if (box.scrollWidth > box.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(box).overflowX)) { if (x > r.right - 40) box.scrollLeft += 14; else if (x < r.left + 40) box.scrollLeft -= 14; }
    if (box.scrollHeight > box.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(box).overflowY)) { if (y > r.bottom - 50) box.scrollTop += 14; else if (y < r.top + 50) box.scrollTop -= 14; }
  }
}, { passive: false });
document.addEventListener('pointerup', () => end(true), true);
document.addEventListener('pointercancel', () => { if (!touch?.data) end(false); }, true);
document.addEventListener('touchend', () => end(true), true);
// some browsers start their own drag on a long press: only the one above should run
document.addEventListener('dragstart', e => { if (touch && e.isTrusted) e.preventDefault(); }, true);
document.addEventListener('contextmenu', e => { if (touch) e.preventDefault(); }, true);
