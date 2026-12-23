(() => {
  const f = document.querySelector('form[data-post="/signup"]'); document.querySelector('[data-print]')?.addEventListener('click', () => window.print()); if (!f) return;
  const { name, slug, country } = f.elements, note = document.createElement('small'); let typed = false, t; slug.closest('label').append(note);
  const ask = async q => (await fetch(`/signup/address?${new URLSearchParams(q)}`)).json();
  f.elements.name.addEventListener('input', () => { if (typed) return; clearTimeout(t); t = setTimeout(async () => { if (f.elements.name.value.trim().length < 2) return; slug.value = (await ask({ name: f.elements.name.value })).slug; note.textContent = ''; }, 350); });
  slug.addEventListener('input', () => { typed = !!slug.value; clearTimeout(t); t = setTimeout(async () => { if (!slug.value) { note.textContent = ''; return; } const r = await ask({ slug: slug.value }); note.textContent = r.free ? 'This address is free' : r.error; note.className = r.free ? 'ok' : 'bad'; }, 350); });
  try { const z = Intl.DateTimeFormat().resolvedOptions().timeZone, m = { 'Asia/Kathmandu': 'NP', 'Asia/Katmandu': 'NP', 'Asia/Dubai': 'AE', 'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Asia/Kuala_Lumpur': 'MY', 'Asia/Riyadh': 'SA', 'Asia/Qatar': 'QA', 'Asia/Bangkok': 'TH', 'Asia/Singapore': 'SG', 'Europe/London': 'GB' }[z]; if (m) country.value = m; } catch { /* keep the first country */ }
  void name;
})();
