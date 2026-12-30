// The "Chat with us" window on the agency website.
(() => {
  const KEY = 'webchat', el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };
  let key = null, timer = null, last = '';
  try { key = localStorage.getItem(KEY); } catch { /* private window */ }
  const keep = k => { key = k; try { if (k) localStorage.setItem(KEY, k); else localStorage.removeItem(KEY); } catch { /* private window */ } };
  const call = async (path, opt = {}) => {
    const r = await fetch(`/site/chat${path}`, { ...opt, headers: { 'X-Requested-With': 'fetch', ...(key ? { 'X-Chat': key } : {}), ...(typeof opt.body === 'string' ? { 'Content-Type': 'application/json' } : {}) } });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(d.error || 'Please try again'), { status: r.status });
    return d;
  };
  const open = el('button', { type: 'button', className: 'wc-open', textContent: 'Chat with us' }), body = el('div', { className: 'wc-body' }), note = el('p', { className: 'wc-note', role: 'alert' });
  const shut = el('button', { type: 'button', className: 'wc-x', textContent: '×', ariaLabel: 'Close the chat' });
  const box = el('section', { className: 'wc', hidden: true, ariaLabel: 'Chat with us' }, el('header', {}, el('b', { textContent: 'Chat with us' }), shut), body, note);
  const field = (name, label, props = {}) => el('label', {}, label, el(props.rows ? 'textarea' : 'input', { name, ...props }));
  const fail = e => { note.textContent = e.message; };
  const stop = () => { clearInterval(timer); timer = null; };
  const start = () => {
    const form = el('form', {}, field('name', 'Your name', { required: true }), field('email', 'Email', { type: 'email' }), field('mobile', 'Mobile', { type: 'tel' }), field('body', 'Your question', { rows: 3, required: true }), el('button', { textContent: 'Start chat' }));
    form.onsubmit = async e => { e.preventDefault(); note.textContent = ''; try { const d = await call('/start', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(form))) }); keep(d.key); chat(); } catch (x) { fail(x); } };
    body.replaceChildren(el('p', { textContent: 'Ask us anything. Leave an email or mobile so we can reach you if you go.' }), form);
  };
  const file = async f => { const r = await fetch(`/site/chat/files/${f.id}`, { headers: { 'X-Chat': key } }); if (!r.ok) return; const a = el('a', { href: URL.createObjectURL(await r.blob()), download: f.name }); a.click(); };
  const chat = () => {
    const list = el('div', { className: 'wc-list', ariaLive: 'polite' }), text = el('textarea', { name: 'body', rows: 2, ariaLabel: 'Message' }), pick = el('input', { type: 'file', name: 'files', ariaLabel: 'Attach a file' });
    const form = el('form', {}, text, pick, el('button', { textContent: 'Send' }));
    last = '';
    const load = async () => {
      try {
        const l = await call('/messages'), now = JSON.stringify(l);
        if (now === last) return; last = now;
        list.replaceChildren(...l.map(m => el('div', { className: m.mine ? 'wc-m wc-mine' : 'wc-m' }, el('small', { textContent: m.mine ? 'You' : m.from }), el('p', { textContent: m.body }), ...m.files.map(f => el('button', { type: 'button', className: 'wc-file', textContent: f.name, onclick: () => file(f) })))));
        list.scrollTop = list.scrollHeight;
      } catch (e) { if (e.status === 403) { stop(); keep(null); start(); } else fail(e); }
    };
    form.onsubmit = async e => { e.preventDefault(); if (!text.value.trim() && !pick.files.length) return; note.textContent = ''; try { await call('/messages', { method: 'POST', body: new FormData(form) }); form.reset(); load(); } catch (x) { fail(x); } };
    body.replaceChildren(list, form);
    stop(); load(); timer = setInterval(() => { if (!document.hidden) load(); }, 5000);
  };
  open.onclick = () => { box.hidden = false; open.hidden = true; if (key) chat(); else start(); };
  shut.onclick = () => { box.hidden = true; open.hidden = false; stop(); };
  document.body.append(open, box);
})();
