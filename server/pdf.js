// Branded PDFs: itineraries, quotations, invoices, receipts, vouchers, travel kits, manifests and reports.
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import { ROOT } from './config.js';
import { baseUrl } from './tenant.js';
import { safeFetch } from './net.js';
import { get, row, rows, setting, localDate } from './db.js';
import { must } from './core.js';
import { money as fmtMoney, fmtDate, fmtDateTime, color, symbol, creditsIn } from './html.js';
import { readFile } from './files.js';
import { count, tr } from '../shared/i18n.js';
import { isOwnLogo, PLANE } from '../shared/brand.js';
import { PRICE_KEYS } from '../shared/pricing.js';
import { arrangeBlocks } from '../shared/docblocks.js';
import { priceItinerary } from './itineraries.js';
import { allocationFields } from './bookings.js';

const F = path.join(ROOT, 'server/assets/fonts');
const FONTS = { main: 'Poppins', inter: 'Inter', deva: 'NotoSansDevanagari', beng: 'NotoSansBengali' };
const INK = '#221838', MUTED = '#665c7c', LINE = '#e7e3f1', SOFT = '#f6f3fc';
const FULL = 515, LEFT = 40, BOTTOM = 780;

const script = s => (/[\u0980-\u09ff\u09f3]/.test(s) ? 'beng' : /[\u0900-\u097f]/.test(s) ? 'deva' : /[→★✓฿₩]/.test(s) ? 'inter' : 'main'); // Poppins has no arrows, stars or ticks
// Amounts print with the currency code (BDT 1,000), the usual way on invoices here. It also keeps mixed lines in one font.
const money = (n, c) => (['USD', 'EUR', 'GBP'].includes(c) ? fmtMoney(n, c) : fmtMoney(n, c).replace(symbol(c), `${c} `));

async function imageBuffer(src) {
  try {
    if (!src) return null;
    let b;
    if (isOwnLogo(src)) src = '/img/logo.png';
    if (src.startsWith('/img/')) b = fs.readFileSync(path.join(ROOT, 'server/assets/img', path.basename(src)));
    else if (src.startsWith('/media/')) { const d = get('documents', src.split('/')[2]); b = d?.entity_type === 'public' ? readFile(d) : null; }
    else if (/^https:\/\//.test(src)) { const r = await safeFetch(src, { signal: AbortSignal.timeout(6000) }); b = Buffer.from(await r.arrayBuffer()); }
    return b && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50)) ? b : null; // PDF images must be JPEG or PNG
  } catch { return null; }
}

const taxName = t => (/%/.test(t.name) ? t.name : `${t.name} ${t.rate}%`);
class Pdf {
  constructor(type, { brand, lang = 'en', title, tpl } = {}) {
    const c = setting('company'), t = tpl || row('doc_templates', 'WHERE type=? AND is_default=1', type) || {};
    this.co = { name: c.name, address: c.address, phone: c.phone, email: c.email, tax_no: c.tax_no, logo: c.logo, ...(brand || {}) };
    this.t = t; this.lang = lang; this.color = color(brand?.color || t.color || c.color); this.accent = color(brand?.color || c.accent); this.hi = color(brand ? brand.color : c.highlight, '#f97171'); this.own = !brand && isOwnLogo(c.logo);
    this.d = new PDFDocument({ size: 'A4', margins: { top: 40, bottom: 50, left: LEFT, right: LEFT }, bufferPages: true, info: { Title: title || type, Author: this.co.name } });
    for (const [k, f] of Object.entries(FONTS)) { this.d.registerFont(k, path.join(F, `${f}_400Regular.ttf`)); this.d.registerFont(k + 'b', path.join(F, `${f}_700Bold.ttf`)); }
    this.chunks = []; this.d.on('data', x => this.chunks.push(x));
    this.done = new Promise((res, rej) => { this.d.on('end', () => res(Buffer.concat(this.chunks))); this.d.on('error', rej); });
  }
  text(s, { x = LEFT, y, w = FULL, size = 10, bold, color: col = INK, align, gap = 2 } = {}) {
    s = String(s ?? ''); const f = script(s);
    if (f === 'beng' || f === 'deva') s = s.replace(/★/g, '*').replace(/→/g, '-').replace(/✓/g, '-');
    this.d.font(f + (bold ? 'b' : '')).fontSize(size).fillColor(col);
    const h = this.d.heightOfString(s || ' ', { width: w, lineGap: gap });
    if (y === undefined) { this.room(Math.min(h, 200)); y = this.d.y; }
    this.d.text(s, x, y, { width: w, align, lineGap: gap });
    return this.d.y;
  }
  room(h) { if (this.d.y + h > BOTTOM) { this.d.addPage(); this.d.y = 40; } }
  gap(n = 8) { this.d.y += n; }
  // Draws the parts of a document in the order the template says. A template without a layout prints as it always did.
  async blocks(type, draw) {
    for (const b of arrangeBlocks(type, this.t.type === type ? this.t.blocks : null)) {
      if (b.hidden) continue;
      if (b.text === undefined) { await draw[b.id]?.(); continue; }
      if (b.title) this.heading(b.title);
      if (b.text) { this.text(b.text, { size: 9.5 }); this.gap(6); }
    }
  }
  rule() { this.d.moveTo(LEFT, this.d.y).lineTo(LEFT + FULL, this.d.y).lineWidth(0.7).strokeColor(LINE).stroke(); this.gap(8); }
  heading(s) { this.room(60); this.gap(10); this.text(s, { size: 13, bold: true, color: this.accent }); this.d.rect(LEFT, this.d.y + 2, 36, 2).fill(this.hi); this.gap(12); }
  async header(title, sub, own) {
    const logo = this.t.show_logo === false ? null : await imageBuffer(this.co.logo);
    let x = LEFT;
    if (logo) { try { this.d.image(logo, LEFT, this.own ? 28 : 36, this.own ? { height: 58 } : { fit: [110, 42] }); x = LEFT + (this.own ? 150 : 120); } catch { /* unreadable logo */ } }
    const plain = logo && this.own; this.text(plain ? setting('company').legal_name || this.co.name : this.co.name, { x, y: 38, w: 175, size: plain ? 9.5 : 14, bold: true, color: plain ? INK : this.accent });
    this.text([this.co.address, [this.co.phone, this.co.email].filter(Boolean).join(' · '), this.co.tax_no && `Tax no. ${this.co.tax_no}`].filter(Boolean).join('\n') || ' ', { x, y: this.d.y + 1, w: 175, size: 8, color: MUTED });
    const left = this.d.y;
    this.text((own && this.t.title) || title, { x: 320, y: 38, w: 235, size: 16, bold: true, color: this.color, align: 'right' });
    if (sub) this.text(sub, { x: 320, w: 235, size: 9, color: MUTED, align: 'right', y: this.d.y });
    this.d.y = Math.max(left, this.d.y, 82) + 9; const y = this.d.y;
    if (this.own) { // the dashed trail and the plane from the logo
      this.d.save().moveTo(LEFT, y).lineTo(LEFT + FULL - 22, y).lineWidth(1).dash(4, { space: 3 }).strokeColor(this.hi).stroke().undash().restore();
      this.d.save().translate(LEFT + FULL - 19, y - 12).scale(0.06).path(PLANE.top).fill(this.hi).path(PLANE.bottom).fill(this.color).restore(); this.d.y = y; this.gap(10);
    } else this.rule();
    if (this.t.header) { this.text(this.t.header, { size: 9, color: MUTED }); this.gap(6); }
  }
  pairs(list, cols = 3) {
    const w = FULL / cols; let y = this.d.y, max = y;
    list = list.filter(p => p[1]);
    list.forEach(([k, v], i) => { if (i % cols === 0 && i) { y = max + 8; } if (i % cols === 0 && y > BOTTOM - 30) { this.d.addPage(); y = 40; max = 40; } this.text(k, { x: LEFT + (i % cols) * w, y, w: w - 10, size: 8, color: MUTED }); this.text(v, { x: LEFT + (i % cols) * w, y: this.d.y, w: w - 10, size: 10, bold: true }); max = Math.max(max, this.d.y); });
    this.d.y = max + 8;
  }
  table(head, data, widths, aligns = [], size = 9) {
    const total = widths.reduce((a, b) => a + b, 0), W = widths.map(w => w / total * FULL);
    const line = (cells, isHead) => {
      const hs = cells.map((c, i) => { const s = String(c ?? ''); this.d.font(script(s) + (isHead ? 'b' : '')).fontSize(size); return this.d.heightOfString(s || ' ', { width: W[i] - 10 }); });
      const h = Math.max(...hs) + 9;
      if (this.d.y + h > BOTTOM) { this.d.addPage(); this.d.y = 40; if (!isHead) line(head, true); }
      const y = this.d.y;
      if (isHead) this.d.rect(LEFT, y, FULL, h).fill(this.accent);
      let x = LEFT;
      cells.forEach((c, i) => { this.text(c, { x: x + 5, y: y + 4, w: W[i] - 10, size, bold: isHead, color: isHead ? '#ffffff' : INK, align: aligns[i], gap: 0 }); x += W[i]; });
      this.d.y = y + h;
      if (!isHead) this.d.moveTo(LEFT, this.d.y).lineTo(LEFT + FULL, this.d.y).lineWidth(0.5).strokeColor(LINE).stroke();
    };
    line(head, true); data.forEach(r => line(r)); this.gap(8);
  }
  totals(list) { for (const [k, v, strong] of list) { this.room(20); const y = this.d.y; if (strong) this.d.rect(315, y - 3, 240, 22).fill(SOFT); this.text(k, { x: 320, y: y + (strong ? 2 : 0), w: 120, size: strong ? 11 : 9, bold: strong, color: strong ? INK : MUTED }); this.text(v, { x: 430, y: y + (strong ? 2 : 0), w: 120, size: strong ? 11 : 9, bold: strong, align: 'right' }); this.d.y = y + (strong ? 26 : 16); } }
  bullets(list) { for (const s of list || []) { if (!s) continue; this.room(16); const y = this.d.y; this.d.circle(LEFT + 4, y + 6, 1.6).fill(this.color); this.text(s, { x: LEFT + 12, y, w: FULL - 12, size: 9.5 }); this.gap(2); } }
  finish() {
    const r = this.d.bufferedPageRange();
    for (let i = r.start; i < r.start + r.count; i++) {
      this.d.switchToPage(i); this.d.page.margins.bottom = 0;
      this.text(this.t.footer || [this.co.name, this.co.phone, this.co.email].filter(Boolean).join(' · '), { x: LEFT, y: 808, w: 420, size: 7.5, color: MUTED });
      this.text(`${i + 1} / ${r.count}`, { x: 455, y: 808, w: 100, size: 7.5, color: MUTED, align: 'right' });
    }
    this.d.end(); return this.done;
  }
}
const agentBrand = id => { const a = id && get('agents', id); return a ? { name: a.branding?.name || a.company, phone: a.branding?.phone || a.mobile, email: a.branding?.email || a.email, address: a.branding?.address || a.city, logo: a.branding?.logo || '', color: a.branding?.color, tax_no: '' } : null; };
const partyText = (x, l) => [count(l, x.adults || 0, 'adults'), x.children ? count(l, x.children, 'children') : ''].filter(Boolean).join(', ');

async function days(p, option, { cover, lang }) {
  const img = await imageBuffer(cover);
  if (img) { p.room(170); const y = p.d.y; try { p.d.save().roundedRect(LEFT, y, FULL, 160, 6).clip().image(img, LEFT, y, { cover: [FULL, 160], align: 'center', valign: 'center' }).restore(); p.d.y = y + 166; const c = creditsIn(cover)[0]; if (c) p.text(`Photo: ${c.by}, ${c.licence}`, { size: 7, color: MUTED }); p.gap(6); } catch { p.d.restore(); } }
  for (const d of option.days || []) {
    p.room(70); const y = p.d.y;
    p.d.roundedRect(LEFT, y, 52, 20, 4).fill(p.color);
    p.text(`${tr(lang, 'day')} ${d.day}`, { x: LEFT, y: y + 4, w: 52, size: 9, bold: true, color: '#fff', align: 'center' });
    p.text(d.title, { x: LEFT + 62, y: y + 2, w: FULL - 62, size: 11.5, bold: true });
    if (d.city) p.text(`${tr(lang, 'overnight')} ${d.city}`, { x: LEFT + 62, w: FULL - 62, size: 8.5, color: MUTED });
    if (d.description) { p.gap(2); p.text(d.description, { x: LEFT + 62, w: FULL - 62, size: 9.5, color: '#3f3557' }); }
    for (const s of d.services || []) { p.gap(2); p.text(`• ${s.title}${s.details ? ` (${s.details})` : ''}`, { x: LEFT + 62, w: FULL - 62, size: 9.5 }); if (s.notes_customer) p.text(s.notes_customer, { x: LEFT + 72, w: FULL - 72, size: 8.5, color: MUTED }); }
    if (d.meals?.length) p.text(`${tr(lang, 'meals')}: ${d.meals.join(', ')}`, { x: LEFT + 62, w: FULL - 62, size: 8.5, color: MUTED });
    if (d.notes_customer) p.text(d.notes_customer, { x: LEFT + 62, w: FULL - 62, size: 8.5, color: MUTED });
    p.gap(10);
  }
}
const lists = (p, o, lang) => ({
  inclusions: () => { if (o.inclusions?.length) { p.heading(tr(lang, 'inclusions')); p.bullets(o.inclusions); } },
  exclusions: () => { if (o.exclusions?.length) { p.heading(tr(lang, 'exclusions')); p.bullets(o.exclusions); } },
  terms: () => { if (o.terms && p.t.show_terms !== false) { p.heading(tr(lang, 'terms')); p.text(o.terms, { size: 8.5, color: MUTED }); } }
});
function priceTotals(p, x, cur, lang) { p.totals([[tr(lang, 'subtotal'), money(x.net + (x.discount || 0), cur)], ...(x.discount ? [[tr(lang, 'discount'), '-' + money(x.discount, cur)]] : []), ...(x.taxes || []).map(t => [taxName(t), money(t.amount, cur)]), [tr(lang, 'total'), money(x.grand, cur), true], [tr(lang, 'per_person'), money(x.per_person, cur)]]); }

const R = {
  async itinerary(id, { tpl } = {}) {
    const it = must(get('itineraries', id), 'Itinerary'), l = it.language || 'en', cust = get('customers', it.customer_id), prices = priceItinerary(it), brand = agentBrand(it.agent_id);
    const p = new Pdf('itinerary', { brand, lang: l, title: it.title, tpl });
    await p.header(tr(l, 'itinerary'), it.ref, true);
    await p.blocks('itinerary', {
      title: () => { p.text(it.title, { size: 19, bold: true, color: p.accent }); p.gap(6); },
      details: () => p.pairs([[tr(l, 'prepared_for'), cust?.name], [tr(l, 'start_date'), fmtDate(it.start_date, l)], [tr(l, 'travellers'), `${partyText(it, l)} · ${it.nights} ${tr(l, 'nights')}`]]),
      plan: async () => { for (const [i, o] of it.options.entries()) { if (it.options.length > 1) p.heading(o.name); await days(p, o, { cover: i ? null : it.cover_image, lang: l }); const x = prices[i]; if (x.sell) { if (it.show_breakup) { p.table([tr(l, 'itinerary'), tr(l, 'price')], x.services.map(s => [s.title, money(s.sell, it.currency)]), [4, 1], ['left', 'right']); } priceTotals(p, x, it.currency, l); } } },
      ...lists(p, it, l),
      consultant: () => { const o = get('users', it.owner_id); if (o && !brand) { p.gap(8); p.text(`${tr(l, 'consultant')}: ${o.name}${o.mobile ? ` · ${o.mobile}` : ''}`, { size: 10, bold: true }); } }
    });
    return p.finish();
  },
  async package(id) {
    const k = must(get('packages', id), 'Package'), p = new Pdf('itinerary', { title: k.name }), price = k.pricing || {};
    await p.header('Holiday brochure', k.code);
    p.text(k.name, { size: 19, bold: true, color: p.accent }); p.gap(4);
    p.text([(k.destinations || []).join(', '), `${k.nights} nights, ${k.days} days`].filter(Boolean).join(' · '), { size: 10, color: MUTED }); p.gap(8);
    if (k.highlights?.length) { p.heading('Highlights'); p.bullets([].concat(k.highlights)); p.gap(6); }
    const keys = PRICE_KEYS.filter(([x]) => k.options.some(o => Number(price[o.name]?.[x])));
    if (keys.length) { p.heading('Price per person'); p.table(['Category', ...keys.map(x => x[1])], k.options.map(o => [o.name, ...keys.map(([x]) => (price[o.name]?.[x] ? money(price[o.name][x], k.currency) : '-'))]), [2, ...keys.map(() => 1.4)], ['left', ...keys.map(() => 'right')]); p.text('Prices depend on the travel date. Taxes are extra.', { size: 8.5, color: MUTED }); }
    p.heading('Day by day'); await days(p, k.options[0] || {}, { cover: k.cover_image, lang: 'en' });
    for (const draw of Object.values(lists(p, k, 'en'))) draw();
    return p.finish();
  },
  async quote(id, { tpl } = {}) {
    const q = must(get('quotes', id), 'Quotation'), s = q.snapshot, l = s.language || 'en', cust = get('customers', q.customer_id);
    const p = new Pdf('quote', { brand: agentBrand(q.agent_id), lang: l, title: q.ref, tpl });
    const own = !tpl && q.template_id && get('doc_templates', q.template_id); if (own) { p.t = own; p.color = color(own.color, p.color); }
    await p.header(tr(l, 'quotation'), `${q.ref} · v${q.version}\n${tr(l, 'valid_until')} ${fmtDate(q.valid_until, l)}`, true);
    await p.blocks('quote', {
      title: () => { p.text(q.title, { size: 17, bold: true, color: p.accent }); p.gap(6); },
      details: () => p.pairs([[tr(l, 'prepared_for'), cust?.name], [tr(l, 'start_date'), fmtDate(s.start_date, l)], [tr(l, 'travellers'), `${partyText(s, l)} · ${s.nights} ${tr(l, 'nights')}`]]),
      price: () => {
        p.heading(`${tr(l, 'price')} · ${q.option_name}`);
        if (s.show_breakup) p.table([tr(l, 'itinerary'), tr(l, 'price')], s.price.services.map(x => [x.title, money(x.sell, q.currency)]), [4, 1], ['left', 'right']);
        priceTotals(p, { net: q.sell_total - q.discount, discount: q.discount, taxes: q.taxes, grand: q.grand_total, per_person: q.grand_total / (q.pax || 1) }, q.currency, l);
      },
      plan: async () => { p.heading(tr(l, 'itinerary')); await days(p, s.option, { cover: s.cover_image, lang: l }); },
      ...lists(p, { ...s, terms: q.terms || s.terms }, l),
      notes: () => { if (q.notes) { p.gap(6); p.text(q.notes, { size: 9 }); } }
    });
    return p.finish();
  },
  async invoice(id, { tpl } = {}) {
    const v = must(get('invoices', id), 'Invoice'), b = get('bookings', v.booking_id), cust = get('customers', v.customer_id), ag = get('agents', v.agent_id), c = setting('company');
    const p = new Pdf('invoice', { title: v.ref, tpl });
    await p.header({ proforma: 'Proforma Invoice', tax: 'Tax Invoice', credit_note: 'Credit Note' }[v.type], `${v.ref}\n${fmtDate(v.date)}`, v.type === 'tax');
    const ent = (cust?.billing_entities || []).find(e => e.name === v.billing_entity);
    await p.blocks('invoice', {
      details: () => p.pairs([['Billed to', [ent?.name || cust?.name || ag?.company, ent?.address || cust?.address || cust?.city, (ent?.tax_no || cust?.tax_no) && `Tax no. ${ent?.tax_no || cust.tax_no}`].filter(Boolean).join('\n')], ['Booking', b?.ref], ['Due date', fmtDate(v.due_date)]]),
      lines: () => {
        p.table(['Description', 'Qty', 'Amount'], (v.items || []).map(i => [i.description, i.qty, money(i.amount, v.currency)]), [6, 1, 2], ['left', 'center', 'right']);
        p.totals([['Subtotal', money(v.subtotal, v.currency)], ...(v.discount ? [['Discount', '-' + money(v.discount, v.currency)]] : []), ...(v.taxes || []).map(t => [taxName(t), money(t.amount, v.currency)]), ['Total', money(v.total, v.currency), true], ...(b && v.type !== 'credit_note' ? [['Paid', money(b.paid_total, v.currency)], ['Balance', money(Math.max(0, b.grand_total - b.paid_total), v.currency)]] : [])]);
      },
      rate: () => { if (v.currency !== c.base_currency) p.text(`Exchange rate: 1 ${v.currency} = ${v.fx_rate} ${c.base_currency}`, { size: 8, color: MUTED }); },
      schedule: () => { if (b && v.type !== 'credit_note') { const s = rows('payment_schedules', "WHERE booking_id=? AND status<>'cancelled' ORDER BY due_date", b.id); if (s.length) { p.heading('Payment schedule'); p.table(['Payment', 'Due', 'Amount', 'Status'], s.map(x => [x.label, fmtDate(x.due_date), money(x.amount, v.currency), x.status === 'paid' ? 'Paid' : 'Due']), [3, 2, 2, 1], ['left', 'left', 'right', 'left']); } } },
      bank: () => { if (c.bank_details && v.type !== 'credit_note') { p.heading('Bank details'); p.text(c.bank_details, { size: 9 }); } },
      notes: () => { if (v.notes) p.text(v.notes, { size: 9 }); },
      terms: () => { if (p.t.terms) { p.heading('Terms'); p.text(p.t.terms, { size: 8.5, color: MUTED }); } }
    });
    return p.finish();
  },
  async receipt(id) {
    const v = must(get('payments', id), 'Payment'), b = get('bookings', v.booking_id), who = get('customers', v.customer_id)?.name || get('agents', v.agent_id)?.company;
    const p = new Pdf('receipt', { title: v.ref });
    await p.header(v.direction === 'out' ? 'Refund Receipt' : 'Payment Receipt', `${v.ref}\n${fmtDate(v.date)}`, v.direction !== 'out');
    p.gap(6); p.text(money(v.amount, v.currency), { size: 26, bold: true, color: p.color }); p.gap(8);
    p.pairs([[v.direction === 'out' ? 'Paid to' : 'Received from', v.payer_name || who], ['Mode', v.mode], ['Reference', v.reference], ['Booking', b && `${b.ref}\n${b.title}`], ['Trip total', b && money(b.grand_total, b.currency)], ['Balance due', b && money(Math.max(0, b.grand_total - b.paid_total), b.currency)]]);
    p.gap(10); p.text('This is a computer-generated receipt.', { size: 8, color: MUTED });
    return p.finish();
  },
  async voucher(id, { tpl } = {}) {
    const s = must(get('booking_services', id), 'Service'), b = get('bookings', s.booking_id);
    const p = new Pdf('voucher', { brand: agentBrand(b.agent_id), title: s.voucher_no || b.ref, tpl });
    await voucherPage(p, s, b);
    return p.finish();
  },
  async kit(id) {
    const b = must(get('bookings', id), 'Booking'), s = b.snapshot || {}, l = s.language || 'en';
    const p = new Pdf('itinerary', { brand: agentBrand(b.agent_id), lang: l, title: `Travel kit ${b.ref}` });
    await p.header('Travel Kit', b.ref);
    p.text(b.title, { size: 19, bold: true, color: p.accent }); p.gap(6);
    p.pairs([['Lead traveller', get('customers', b.customer_id)?.name], ['Travel dates', `${fmtDate(b.start_date)} to ${fmtDate(b.end_date)}`], ['Travellers', partyText(b, l)]]);
    const tk = rows('tickets', "WHERE booking_id=? AND status<>'cancelled' ORDER BY departs_at", id);
    if (tk.length) { p.heading('Flights and tickets'); p.table(['Service', 'From → To', 'Departs', 'Arrives', 'PNR'], tk.map(t => [`${t.carrier} ${t.number || ''}`, `${t.from_place} → ${t.to_place}`, fmtDateTime(t.departs_at), fmtDateTime(t.arrives_at), t.pnr]), [3, 3, 3, 3, 2]); }
    const al = rows('allocations', 'WHERE booking_id=? ORDER BY date_from', id).map(a => [a, allocationFields(a)]);
    if (al.length) { p.heading('Driver and pickup'); p.table(['Dates', 'Driver / guide', 'Vehicle', 'Pickup'], al.map(([a, f]) => [`${fmtDate(a.date_from)}${a.date_to !== a.date_from ? ` to ${fmtDate(a.date_to)}` : ''}`, `${f.driver}\n${f.driver_phone}`, f.vehicle, `${f.pickup_time}\n${f.pickup_place}`]), [2, 3, 2, 3]); }
    const ins = rows('insurance_policies', 'WHERE booking_id=?', id);
    if (ins.length) { p.heading('Travel insurance'); p.table(['Traveller', 'Policy number', 'Valid'], ins.map(i => [get('travellers', i.traveller_id)?.name, i.policy_no, `${fmtDate(i.from_date)} to ${fmtDate(i.to_date)}`]), [2, 2, 2]); }
    if (s.option?.days?.length) { p.heading(tr(l, 'itinerary')); await days(p, s.option, { cover: s.cover_image, lang: l }); }
    const ec = emergencyFor(b);
    p.heading('Emergency contacts'); p.table(['Contact', 'Phone', 'Available'], [...(setting('company').emergency_phone ? [[`${p.co.name} 24x7`, setting('company').emergency_phone, 'Any time']] : []), ...ec.map(e => [`${e.name}${e.role ? `, ${e.role}` : ''}`, e.mobile, e.available || '24x7'])], [3, 2, 2]);
    for (const v of rows('booking_services', "WHERE booking_id=? AND voucher_issued_at IS NOT NULL AND status='confirmed' ORDER BY date", id)) { p.d.addPage(); p.d.y = 40; await voucherPage(p, v, b); }
    return p.finish();
  },
  async rooming(id) {
    const d = must(get('departures', id), 'Departure'), p = new Pdf('voucher', { title: d.name });
    await p.header('Rooming List', `${d.name}\n${fmtDate(d.start_date)} to ${fmtDate(d.end_date)}`);
    let n = 0; const out = [];
    for (const s of rows('departure_seats', "WHERE departure_id=? AND status='booked' ORDER BY id", id)) { const names = passengers(s); let i = 0; for (const r of s.rooming?.length ? s.rooming : [{ type: 'Room', pax: s.seats }]) { out.push([++n, r.type, r.names ? `${r.names}${r.share ? ` (with ${r.share})` : ''}` : names.slice(i, i + r.pax).map(x => x.name).join(', ') || s.name, s.booking_id ? get('bookings', s.booking_id).ref : '', r.room_no || '']); i += r.pax; } }
    p.table(['#', 'Room', 'Guests', 'Booking', 'Room no.'], out, [0.5, 1.2, 4, 1.8, 1]);
    return p.finish();
  },
  async manifest(id, { identity = true } = {}) {
    const d = must(get('departures', id), 'Departure'), p = new Pdf('voucher', { title: d.name });
    await p.header('Passenger Manifest', `${d.name}\n${fmtDate(d.start_date)} to ${fmtDate(d.end_date)}`);
    p.pairs([['Tour leader', get('users', d.leader_id)?.name], ['Guide', get('guides', d.guide_id)?.name], ['Seats', String(d.seats)]]);
    let n = 0;
    p.table(['#', 'Name', 'Gender', 'Born', 'Passport', 'Expiry', 'Meal', 'Booking'], rows('departure_seats', "WHERE departure_id=? AND status='booked' ORDER BY id", id).flatMap(s => passengers(s).map(t => [++n, t.name, t.gender, fmtDate(t.dob), identity ? t.passport_no : '', fmtDate(t.passport_expiry), t.meal, get('bookings', s.booking_id)?.ref])), [0.5, 3, 1, 1.6, 1.6, 1.6, 1, 2], [], 8);
    return p.finish();
  },
  async table(_, { title, sub, header, data }) {
    const p = new Pdf('report', { title });
    await p.header(title, sub || fmtDate(localDate()));
    p.table(header, data.map(r => r.map(v => (typeof v === 'number' ? v.toLocaleString('en-US') : v))), header.map((h, i) => Math.min(6, Math.max(1.5, String(h).length / 6, ...data.slice(0, 50).map(r => String(r[i] ?? '').length / 6)))), header.map((_, i) => (data.length && typeof data[0][i] === 'number' ? 'right' : 'left')), header.length > 7 ? 7 : 8.5);
    return p.finish();
  }
};
export function passengers(seat) {
  const list = seat.booking_id ? rows('booking_travellers', 'WHERE booking_id=? ORDER BY lead DESC, id', seat.booking_id).map(x => get('travellers', x.traveller_id)).filter(Boolean) : [];
  while (list.length < seat.seats) list.push({ name: list.length ? `${seat.name || 'Guest'} (guest ${list.length + 1})` : seat.name });
  return list;
}
export function emergencyFor(b) {
  const dest = (b.destinations || []).map(d => d.toLowerCase());
  return rows('emergency_contacts').filter(e => !e.destination_id || dest.includes((get('destinations', e.destination_id)?.name || '').toLowerCase()) || dest.includes((e.city || '').toLowerCase()));
}
async function voucherPage(p, s, b) {
  const sup = get('suppliers', s.supplier_id), h = s.type === 'hotel' && get('hotels', s.ref_id);
  await p.header({ hotel: 'Hotel Voucher', transfer: 'Transfer Voucher', activity: 'Activity Voucher' }[s.type] || 'Service Voucher', s.voucher_no || 'Not issued', true);
  await p.blocks('voucher', {
    service: async () => {
      const y = p.d.y;
      p.text(s.title, { size: 16, bold: true, color: p.accent, w: 400 }); if (s.details) p.text(s.details, { size: 10, color: MUTED, w: 400 });
      try { p.d.image(await QRCode.toBuffer(`${baseUrl()}/kit/${b.kit_token}`, { margin: 0, width: 180 }), 490, y, { width: 62 }); } catch { /* the code is a convenience */ }
      p.d.y = Math.max(p.d.y, y + 70);
    },
    details: () => p.pairs([['Lead guest', get('customers', b.customer_id)?.name], ['Guests', partyText(b, 'en') + (b.infants ? `, ${b.infants} infants` : '')], ['Booking', b.ref], [s.type === 'hotel' ? 'Check-in' : 'Date', fmtDate(s.date) + (h?.check_in_time ? `, ${h.check_in_time}` : '')], [s.type === 'hotel' ? 'Check-out' : null, s.type === 'hotel' ? fmtDate(s.end_date) + (h?.check_out_time ? `, ${h.check_out_time}` : '') : ''], ['Confirmation no.', s.confirmation_no], ['City', s.city], ['Provided by', h?.name || sup?.name], ['Contact', h?.contacts?.[0]?.mobile || sup?.mobile]]),
    address: () => { if (h?.address) p.text(h.address, { size: 9, color: MUTED }); },
    notes: () => { if (s.notes_customer) { p.heading('Notes'); p.text(s.notes_customer); } },
    fine: () => { p.gap(10); p.text(p.t.type === 'voucher' && p.t.terms ? p.t.terms : 'Please carry a printed or digital copy of this voucher with a photo ID. Extras are payable directly.', { size: 8.5, color: MUTED }); }
  });
}
export function renderPdf(kind, id, opt) { if (!R[kind]) throw new Error(`Unknown document type ${kind}`); return R[kind](id, opt); }
