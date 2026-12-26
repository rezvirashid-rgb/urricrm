(() => {
  const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const post = async (url, data) => {
    const file = data instanceof FormData, r = await fetch(url, { method: 'POST', headers: { ...(file ? {} : { 'Content-Type': 'application/json' }), 'X-Requested-With': 'fetch' }, body: file ? data : JSON.stringify(data || {}) });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'Something went wrong. Please try again.'); return j;
  };
  const say = (el, text, kind) => { if (el) { el.textContent = text; el.className = `note full ${kind || ''}`; } };
  const values = f => { const o = {}; for (const [k, v] of new FormData(f)) if (v !== '') o[k] = v; return o; };
  const act = r => { if (r.url) location.href = r.url; else if (r.reload) location.reload(); };

  $$('form[data-post]').forEach(f => f.addEventListener('submit', async e => {
    e.preventDefault(); const b = $('button', f), n = $('[role=status]', f); b.disabled = true; say(n, '');
    if (f.dataset.geo && f.elements.where?.checked && navigator.geolocation) await new Promise(done => navigator.geolocation.getCurrentPosition(p => { f.elements.lat.value = p.coords.latitude; f.elements.lng.value = p.coords.longitude; done(); }, done, { timeout: 8000, enableHighAccuracy: true }));
    try { const r = await post(f.dataset.post, $('input[type=file]', f) ? new FormData(f) : values(f)); if (r.message) { say(n, r.message, 'good'); f.reset(); b.hidden = true; } act(r); } catch (x) { say(n, x.message, 'bad'); }
    b.disabled = false;
  }));

  const book = $('#book');
  if (book) {
    const box = $('.price-box', book), own = $('.own-date', book), dep = book.elements.departure_id, note = $('[role=status]', book), contact = $('.contact', book); let last = null, timer, run = 0;
    const sync = () => { if (own) own.hidden = !!dep?.value; };
    const fmt = (v, c) => `${v < 0 ? '-' : ''}${{ BDT: '৳', NPR: 'रू ', USD: '$' }[c] || `${c} `}${new Intl.NumberFormat(/^(BDT|NPR|INR|BTN)$/.test(c) ? 'en-IN' : 'en-US', { maximumFractionDigits: 0 }).format(Math.abs(v))}`;
    const line = (t, a, b) => { const r = document.createElement('tr'); if (b) r.className = 'sum'; for (const x of [t, a]) { const d = document.createElement('td'); d.textContent = x; r.append(d); } return r; };
    const price = async () => {
      const d = { ...values(book), slug: book.dataset.slug }; last = null; if (!d.date && !d.departure_id) return; const id = ++run;
      try {
        const p = await post(book.dataset.price || '/site/api/price', d); if (id !== run) return;
        if (!p.available) { box.textContent = p.reason || 'Not available on this date'; return; }
        const t = document.createElement('table'); (p.lines || []).forEach(l => t.append(line(`${l.label}${l.qty ? ` × ${l.qty}` : ''}`, fmt(l.amount, p.currency)))); if (p.discount) t.append(line('Discount', `-${fmt(p.discount, p.currency)}`)); (p.taxes || []).forEach(x => t.append(line(x.name, fmt(x.amount, p.currency)))); t.append(line('Total', fmt(p.grand, p.currency), true));
        box.replaceChildren(t, ...(p.notes || []).map(x => { const e = document.createElement('p'); e.className = 'note'; e.textContent = x; return e; })); last = p.grand;
      } catch (x) { if (id === run) box.textContent = x.message; }
    };
    book.addEventListener('input', e => { if (contact.contains(e.target)) return; sync(); clearTimeout(timer); timer = setTimeout(price, 300); });
    book.addEventListener('submit', async e => {
      e.preventDefault(); say(note, ''); if (last == null) return say(note, 'Choose a date that is available first.', 'bad');
      if (contact.hidden) { contact.hidden = false; $('input', contact).focus(); book.elements.go.textContent = book.dataset.send ? 'Join now' : 'Confirm booking'; return; }
      const b = book.elements.go; b.disabled = true; try { act(await post(book.dataset.send || '/site/api/book', { ...values(book), slug: book.dataset.slug, expected: last })); } catch (x) { say(note, x.message, 'bad'); price(); } b.disabled = false;
    });
    // Choices kept from an earlier visit come back through the address.
    const back = new URLSearchParams(location.search); for (const k of ['tier', 'departure_id', 'date', 'adults', 'children', 'infants']) if (back.get(k) && book.elements[k]) { const el = book.elements[k], old = el.value; el.value = back.get(k); if (el.tagName === 'SELECT' && el.selectedIndex < 0) el.value = old; }
    let kept = ''; const keep = () => { const d = { ...values(book), slug: book.dataset.slug, expected: last }; if (!d.remind || !(d.mobile || d.email)) return; const s = JSON.stringify(d); if (s === kept) return; kept = s; post('/site/api/save', d).catch(() => {}); };
    if (book.elements.remind) contact.addEventListener('change', keep);
    sync(); if (dep?.value || book.elements.date?.value) price();
  }

  // Saved trips stay on this device; the address of the page carries them only to show and compare them.
  const mem = { get: () => { try { return JSON.parse(localStorage.getItem('trips')) || []; } catch { return []; } }, set: l => { try { localStorage.setItem('trips', JSON.stringify(l.slice(0, 12))); } catch { /* private window */ } } };
  const nav = $('.top nav a[href="/site#trips"]'), savedLink = () => { let a = $('#savedlink'); const n = mem.get().length; if (!n) return a?.remove(); if (!a && nav) { a = document.createElement('a'); a.id = 'savedlink'; nav.after(a); } if (a) { a.href = `/site/saved?t=${encodeURIComponent(mem.get().join(','))}`; a.textContent = `Saved (${n})`; } };
  $$('[data-save]').forEach(b => { const s = b.dataset.save, show = () => { const on = mem.get().includes(s); b.setAttribute('aria-pressed', on); b.textContent = on ? 'Saved. Remove' : 'Save this trip'; savedLink(); let a = $('#seesaved'); if (on && !a) { a = document.createElement('a'); a.id = 'seesaved'; a.className = 'btn ghost'; a.textContent = 'See and compare'; b.after(a); } if (a) { a.hidden = !on; a.href = `/site/saved?t=${encodeURIComponent(mem.get().join(','))}`; } }; b.addEventListener('click', () => { const l = mem.get(); mem.set(l.includes(s) ? l.filter(x => x !== s) : [s, ...l]); show(); }); show(); });
  savedLink(); $('[data-forget]')?.addEventListener('click', () => { mem.set([]); location.href = '/site/saved'; });
  $$('[data-print]').forEach(b => b.addEventListener('click', () => window.print()));

  const it = $('#itin');
  if (it) {
    const url = `/i/${it.dataset.token}`, note = $('aside [role=status]', it), dlg = $('#ask'); let mode = 'changes';
    const maps = () => $$('.map', it).forEach(m => {
      if (m.dataset.ready || m.offsetParent === null || !window.L) return; m.dataset.ready = 1; const pl = JSON.parse(m.dataset.places), map = L.map(m, { scrollWheelZoom: false });
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxZoom: 18 }).addTo(map); const pts = pl.map(p => [p.lat, p.lng]);
      pl.forEach((p, i) => L.circleMarker([p.lat, p.lng], { radius: 9, weight: 3, color: '#fff', fillColor: getComputedStyle(document.documentElement).getPropertyValue('--brand').trim(), fillOpacity: 1 }).addTo(map).bindTooltip(`${i + 1}. ${p.city.replace(/[<&]/g, '')}`, { permanent: pl.length < 6, direction: 'top' }));
      if (pts.length > 1) { L.polyline(pts, { color: getComputedStyle(document.documentElement).getPropertyValue('--hi').trim() || '#f97171', weight: 2, dashArray: '6 6' }).addTo(map); map.fitBounds(pts, { padding: [46, 46] }); } else map.setView(pts[0], 9);
    });
    $$('.tabs button', it).forEach(b => b.addEventListener('click', () => { $$('.tabs button', it).forEach(x => x.setAttribute('aria-selected', x === b)); $$('.opt', it).forEach(o => { o.hidden = o.dataset.opt !== b.dataset.opt; }); maps(); }));
    const option = () => $('aside .opt:not([hidden])', it)?.dataset.id;
    $$('[data-act]', it).forEach(b => b.addEventListener('click', async () => {
      const a = b.dataset.act; if (a === 'changes' || a === 'chat') { mode = a; if (dlg) { $('h2', dlg) && ($('h2', dlg).textContent = b.textContent); dlg.showModal(); } return; }
      b.disabled = true; try { const r = await post(`${url}/accept`, { option_id: option() }); say(note, r.message, 'good'); if (r.url) setTimeout(() => act(r), a === 'pay' ? 0 : 1500); else $$('[data-act=accept],[data-act=pay]', it).forEach(x => { x.hidden = true; }); } catch (x) { say(note, x.message, 'bad'); b.disabled = false; }
    }));
    dlg?.addEventListener('submit', async e => { e.preventDefault(); if (e.submitter?.value === 'cancel') return dlg.close(); const t = $('textarea', dlg); try { const r = await post(`${url}/${mode === 'chat' ? 'message' : 'changes'}`, { text: t.value }); t.value = ''; dlg.close(); say(note, r.message || 'Sent. Your consultant will reply soon.', 'good'); } catch (x) { say($('[role=status]', dlg) || note, x.message, 'bad'); } });
    if (it.dataset.view) setInterval(() => { if (!document.hidden) post(`${url}/ping`, { view: Number(it.dataset.view), seconds: 15 }).catch(() => {}); }, 15000);
    maps(); window.addEventListener('load', maps);
  }

  // The live trip page: kept on the phone for places without internet.
  if ($('#live')) {
    const off = $('.offline'), show = () => { if (off) off.hidden = navigator.onLine; }; window.addEventListener('online', () => location.reload()); window.addEventListener('offline', show); show();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/kit/sw.js', { scope: '/kit/' }).then(() => navigator.serviceWorker.ready).then(() => { const pdf = $('a[href$="/pdf"]'), key = `kept:${location.pathname}:${new Date().toDateString()}`; if (navigator.onLine && !sessionStorage.getItem(key)) { sessionStorage.setItem(key, 1); fetch(location.href); if (pdf) fetch(pdf.href); } }).catch(() => {});
    const pack = $('[data-pack]'); if (pack) { const k = `pack:${pack.dataset.pack}`; let have = []; try { have = JSON.parse(localStorage.getItem(k)) || []; } catch { /* first visit */ } $$('input', pack).forEach(x => { x.checked = have.includes(x.value); x.addEventListener('change', () => localStorage.setItem(k, JSON.stringify($$('input:checked', pack).map(y => y.value)))); }); }
    const chat = $('.chat'); if (chat) chat.scrollTop = chat.scrollHeight;
  }

  // Chat on the trip, driver, guide and leader pages. It looks for new messages every few seconds.
  $$('[data-talk]').forEach(box => {
    const base = box.dataset.talk, el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
    let room = null, seen = '', busy = false;
    const tabs = el('div', 'acts'), who = el('p', 'mute'), list = el('div', 'chat'), note = el('p', 'note full'), form = el('form', 'form one'), text = el('textarea'), file = el('input'), send = el('button', 'btn', 'Send'), mic = el('button', 'btn ghost', 'Record voice');
    text.rows = 2; text.setAttribute('aria-label', 'Your message'); text.placeholder = 'Write a message'; file.type = 'file'; file.multiple = true; file.accept = 'image/*,application/pdf,audio/*'; file.setAttribute('aria-label', 'Add a photo or file'); mic.type = 'button'; note.setAttribute('role', 'status');
    const acts = el('div', 'acts'); acts.append(send, mic); form.append(text, file, acts, note); box.replaceChildren(tabs, who, list, form);
    if (!navigator.mediaDevices || !window.MediaRecorder) mic.hidden = true;
    const get = async url => { const r = await fetch(url, { headers: { 'X-Requested-With': 'fetch' } }); const j = await r.json(); if (!r.ok) throw new Error(j.error); return j; };
    const show = d => {
      const key = JSON.stringify([room, d.messages.map(m => [m.id, m.seen]), d.closed]); if (key === seen) return; seen = key;
      who.textContent = d.members.length > 1 ? `In this chat: our team, ${d.members.map(m => (m.me ? 'you' : `${m.name} (${m.role})`)).join(', ')}` : '';
      list.replaceChildren(...d.messages.map(m => {
        const p = el('p', m.mine ? 'mine' : ''); if (!m.mine) p.append(el('b', '', `${m.name}${m.staff ? '' : ` (${m.role})`}`), el('br'));
        if (m.file) { if (/^audio|webm/.test(m.file.mime)) { const a = el('audio'); a.controls = true; a.preload = 'none'; a.src = m.file.url; p.append(a); } else { const a = el('a', '', m.file.name); a.href = m.file.url; a.target = '_blank'; a.rel = 'noreferrer'; if (/^image/.test(m.file.mime)) { const i = el('img'); i.src = m.file.url; i.alt = m.file.name; i.loading = 'lazy'; a.replaceChildren(i); } p.append(a); } }
        else p.append(el('span', '', m.body));
        p.append(el('small', '', `${new Date(m.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}${m.seen ? ' · Seen' : ''}`)); return p;
      }));
      list.scrollTop = list.scrollHeight; form.hidden = d.closed; if (d.closed) who.textContent = 'This chat is closed. Please call us.';
    };
    const load = async () => {
      try {
        const { rooms } = await get(base); if (!rooms.length) { box.replaceChildren(el('p', 'mute', 'No chat yet.')); return; }
        if (!rooms.some(r => String(r.id) === String(room))) room = rooms[0].id;
        tabs.replaceChildren(...(rooms.length > 1 ? rooms.map(r => { const b = el('button', `btn${String(r.id) === String(room) ? '' : ' ghost'}`, `${r.title}${r.unread && String(r.id) !== String(room) ? ` (${r.unread})` : ''}`); b.type = 'button'; b.onclick = () => { room = r.id; seen = ''; load(); }; return b; }) : []));
        const at = room, d = await get(`${base}/${at}`); if (at === room) show(d);
      } catch { /* offline, or the link stopped working: the next look tries again */ }
    };
    const submit = async files => {
      if (busy || (!text.value.trim() && !files.length)) return; busy = true; send.disabled = true; say(note, '');
      const data = new FormData(); if (text.value.trim()) data.append('body', text.value); for (const f of files) data.append('files', f);
      try { show(await post(`${base}/${room}`, data)); text.value = ''; file.value = ''; } catch (x) { say(note, x.message, 'bad'); }
      busy = false; send.disabled = false;
    };
    form.addEventListener('submit', e => { e.preventDefault(); submit([...file.files]); });
    let rec = null;
    mic.addEventListener('click', async () => {
      if (rec) { rec.stop(); return; }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true }), parts = []; rec = new MediaRecorder(stream);
        rec.ondataavailable = e => parts.push(e.data);
        rec.onstop = () => { stream.getTracks().forEach(t => t.stop()); const type = rec.mimeType.split(';')[0] || 'audio/webm'; rec = null; mic.textContent = 'Record voice'; submit([new File(parts, `voice.${type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'}`, { type })]); };
        rec.start(); mic.textContent = 'Stop and send';
      } catch { say(note, 'The microphone is not available', 'bad'); }
    });
    load(); setInterval(() => { if (!document.hidden) load(); }, 6000);
  });
})();
