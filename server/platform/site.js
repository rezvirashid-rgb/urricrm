// The platform's public pages: what it is, prices, sign-up, find my agency, and paying an invoice.
import express from 'express';
import { rows, row, get, insert, update, setting, minutesFromNow, now, run } from '../db.js';
import { bad, must, limit, clientIp, forbidden, HttpError } from '../core.js';
import { esc, nl2br, fmtDate, color } from '../html.js';
import { token, sha256, digits, hashPassword, safeEqual } from '../crypto.js';
import { normEmail } from '../comms.js';
import { live } from '../integrations.js';
import { money } from '../../shared/money.js';
import { COUNTRIES, countryOf } from '../../shared/countries.js';
import { FEATURES } from '../../shared/plans.js';
import { checkPassword } from '../routes/auth.js';
import { conf, createAgency, addressOf, listAgencies, inAgency, checkSlug, suggestSlug, productName, root, mail, setAgency } from './index.js';
import { priceOf, startCheckout, checkInvoice, sendProof, canPayOnline, readCoupon } from './billing.js';

const co = () => setting('company');
const shell = (title, body, { index = false, desc = '', bare = false } = {}) => {
  const c = co(), k = conf(), logo = c.logo === '/img/logo.svg' ? '<img src="/icon.svg" alt="" height="34">' : /^\/|^https:/.test(c.logo || '') ? `<img src="${esc(c.logo)}" alt="" height="38">` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>${desc ? `<meta name="description" content="${esc(desc)}">` : ''}${index ? '' : '<meta name="robots" content="noindex">'}<meta name="theme-color" content="${color(c.color)}"><link rel="icon" href="/icon.svg"><link rel="stylesheet" href="/static/site.css"><link rel="stylesheet" href="/static/platform.css"><style>:root{--brand:${color(c.color)};--ink:${color(c.accent)};--hi:${color(c.highlight, '#f97171')}}</style></head><body class="plat"><header class="top"><div class="wrap"><a class="logo pname" href="/">${logo}<span>${esc(c.name)}</span></a>${bare ? '' : `<nav><a href="/#what">What it does</a><a href="/#prices">Prices</a><a href="/#questions">Questions</a></nav><a class="tel" href="/find">Sign in</a>${k.signup === 'closed' ? '' : '<a class="btn" href="/signup">Start free trial</a>'}`}</div></header><main>${body}</main><footer class="foot"><div class="wrap"><div><b>${esc(c.name)}</b><p>${esc(k.tagline)}</p></div><div>${[k.support_email && `<a href="mailto:${esc(k.support_email)}">${esc(k.support_email)}</a>`, k.support_phone && `<a href="tel:${esc(k.support_phone)}">${esc(k.support_phone)}</a>`, k.address && `<span>${nl2br(k.address)}</span>`].filter(Boolean).join('')}</div><div>${k.terms ? '<a href="/terms">Terms</a>' : ''}${k.privacy ? '<a href="/privacy">Privacy</a>' : ''}<a href="/find">Find my agency</a></div></div></footer><script src="/static/site.js" defer></script><script src="/static/platform.js" defer></script></body></html>`;
};
export const plain = (title, text) => shell(title, `<section class="wrap narrow msg"><h1>${esc(title)}</h1><p>${esc(text)}</p></section>`, { bare: true });
const text = (title, body) => shell(title, `<section class="wrap narrow"><h1>${esc(title)}</h1><p>${nl2br(body)}</p></section>`);
const own = (req, _res, next) => { if (!req.headers['x-requested-with']) throw forbidden('Missing request header'); next(); };

export const site = express.Router();
const plans = () => rows('plans', 'WHERE public=1 AND active=1 ORDER BY position');

const AREAS = [
  ['Sell one thing or a whole trip', 'A visa, a hotel night, an air ticket, or a ten-day tour. Compare what each vendor charges, add your profit and send one clear price.'],
  ['Never lose an enquiry', 'WhatsApp, calls, email, your website and walk-ins land in one list, go to the right person, and remind them until the customer has an answer.'],
  ['Run the trip', 'Supplier requests, vouchers, drivers, guides, passports and visa files, with a list of what is still missing before each departure.'],
  ['Know what you earned', 'Invoices, part payments, supplier bills, refunds and commission in every currency, with the profit on each booking.'],
  ['Work with other agents', 'Give sub-agents their own prices, credit and login. They search and book by themselves and you approve.'],
  ['A page for every customer', 'Trip plan, documents, payments and messages on the phone, without installing anything.']
];
const QA = k => [
  ['Can I try it before I pay?', `Yes. The trial lasts ${k.trial_days} days with every feature on, and you do not need a card.`],
  ['Can other agencies see my customers?', 'No. Every agency has its own separate database and its own encryption key.'],
  ['What if I stop?', 'You can download all your data as spreadsheets and files at any time, also after the subscription ends.'],
  ['Which currencies does it handle?', 'Sell in taka, Nepalese rupees, US dollars and more than twenty others. Buy in one currency and sell in another.'],
  ['Do I need a computer person?', 'No. Your account is ready in a minute, with currencies, message texts, visa checklists and a directory of hotels and airlines to start from.']
];
const priceBox = (cur, cycle, k) => plans().map(p => {
  const x = priceOf(p, cycle, cur), has = new Set(p.features || []), l = p.limits || {}, n = (v, w) => (Number(v) ? `${v} ${w}` : `Unlimited ${w}`);
  return `<article class="plan${p.highlight ? ' best' : ''}"><h3>${esc(p.name)}</h3><p>${esc(p.description)}</p><p class="amt">${x ? `<b>${esc(money(x.amount, x.currency))}</b> ${cycle === 'year' ? 'a year' : 'a month'}` : '<b>Ask us</b>'}</p><ul class="ticks"><li>${n(l.users, 'staff logins')}</li><li>${n(l.bookings, 'bookings a month')}</li><li>${Number(l.branches) === 1 ? '1 branch' : n(l.branches, 'branches')}</li>${FEATURES.filter(f => has.has(f[0])).map(f => `<li>${esc(f[1])}</li>`).join('')}</ul>${k.signup === 'closed' ? '' : `<a class="btn${p.highlight ? '' : ' ghost'}" href="/signup?plan=${p.id}&amp;cycle=${cycle}">Try ${esc(p.name)}</a>`}</article>`;
}).join('');

site.get('/', (req, res) => {
  const k = conf(), cur = k.currencies.includes(req.query.cur) ? req.query.cur : k.currencies[0] || 'USD', cycle = req.query.cycle === 'year' ? 'year' : 'month', c = co();
  const pick = (o, label, on) => `<a href="/?${new URLSearchParams({ cur, cycle, ...o })}#prices"${on ? ' aria-current="true"' : ''}>${label}</a>`;
  res.send(shell(`${c.name}: software for travel agencies`, `<section class="wrap lead-in"><div><h1>Run your whole travel agency from one screen</h1><p class="lead">${esc(k.tagline)}. Made for agencies in Bangladesh, Nepal and everywhere their customers travel.</p>${k.signup === 'closed' ? `<p>New sign-ups are closed at the moment.${k.support_email ? ` Write to <a href="mailto:${esc(k.support_email)}">${esc(k.support_email)}</a>.` : ''}</p>` : `<p class="row"><a class="btn" href="/signup">Start free trial</a><a class="btn ghost" href="#prices">See prices</a></p><p class="note">${k.trial_days} days, every feature, no card.</p>`}</div><img src="/img/product-sale.png" alt="One sale with a visa, an air ticket and a hotel, each from a different vendor" width="1200" height="760"></section>
<section class="band" id="what"><div class="wrap"><h2>What it does</h2><div class="areas">${AREAS.map(([t, d]) => `<div><h3>${t}</h3><p>${d}</p></div>`).join('')}</div></div></section>
<section class="wrap" id="prices"><div class="phead"><h2>Prices</h2><p class="pick">${pick({ cycle: 'month' }, 'Monthly', cycle === 'month')}${pick({ cycle: 'year' }, 'Yearly', cycle === 'year')}</p><p class="pick">${k.currencies.map(x => pick({ cur: x }, x, x === cur)).join('')}</p></div><div class="plans">${priceBox(cur, cycle, k)}</div>${Number(k.tax_rate) ? `<p class="note">${esc(k.tax_name || 'Tax')} of ${esc(k.tax_rate)}% is added.</p>` : ''}</section>
<section class="wrap" id="questions"><h2>Questions</h2>${QA(k).map(([q, a]) => `<details><summary>${q}</summary><p>${a}</p></details>`).join('')}</section>`, { index: true, desc: k.tagline }));
});

// ── Sign-up ─────────────────────────────────────────────────────
site.get('/signup', (req, res) => {
  const k = conf(); if (k.signup === 'closed') return res.send(plain('Sign-up is closed', k.support_email ? `Please write to ${k.support_email}.` : 'Please try again later.'));
  const p = plans(), at = Number(req.query.plan) || p.find(x => x.highlight)?.id || p[0]?.id, cycle = req.query.cycle === 'year' ? 'year' : 'month';
  res.send(shell('Start your free trial', `<section class="wrap sign"><div><h1>Start your free trial</h1><p>${k.trial_days} days with every feature. No card.</p><ul class="ticks"><li>Your own address and your own database</li><li>Currencies, message texts and visa checklists are ready</li><li>Download your data whenever you like</li></ul></div>
<form class="form" data-post="/signup"><input type="hidden" name="cycle" value="${cycle}"><label class="full">Agency name<input name="name" required maxlength="80" autocomplete="organization"></label><label class="full">Your web address<span class="addr"><input name="slug" required pattern="[a-z][a-z0-9\\-]+[a-z0-9]" maxlength="30" spellcheck="false" autocapitalize="none"><i>.${esc(root.host)}</i></span></label><label>Your name<input name="contact_name" required maxlength="80" autocomplete="name"></label><label>Country<select name="country" required>${COUNTRIES.map(c => `<option value="${c.code}">${esc(c.name)} (${c.currency})</option>`).join('')}</select></label><label>Work email<input name="email" type="email" required autocomplete="email"></label><label>Mobile or WhatsApp<input name="phone" type="tel" autocomplete="tel"></label><label class="full">Password<input name="password" type="password" required minlength="10" autocomplete="new-password"><small>At least 10 characters, with letters and a number</small></label><label>Plan after the trial<select name="plan_id">${p.map(x => `<option value="${x.id}"${x.id === at ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label><label>Discount code<input name="coupon" maxlength="40"></label><label class="check full"><input type="checkbox" name="directory" value="1" checked> Add the directory of hotels, operators and airlines to start from</label>${k.terms ? '<label class="check full"><input type="checkbox" name="agree" value="1" required> <span>I agree to the <a href="/terms" target="_blank">terms</a></span></label>' : ''}<button class="btn">Create my agency</button><p class="note full" role="status"></p></form></section>`));
});
site.get('/signup/address', (req, res) => { limit(`slug:${clientIp(req)}`, 120, 300); if (req.query.name) return res.json({ slug: suggestSlug(req.query.name) }); try { res.json({ slug: checkSlug(req.query.slug), free: true }); } catch (e) { res.json({ free: false, error: e.message }); } });
site.post('/signup', own, (req, res) => {
  const k = conf(), d = req.body || {}, ip = clientIp(req); if (k.signup === 'closed') throw forbidden('Sign-up is closed'); limit(`signup:${ip}`, 8, 3600);
  const email = normEmail(d.email); if (!/^\S+@\S+\.\S+$/.test(email)) throw bad('Enter a valid email address'); checkPassword(d.password); if (k.terms && !d.agree) throw bad('Please agree to the terms');
  if (!countryOf(d.country)) throw bad('Choose a country'); checkSlug(d.slug); readCoupon(d.coupon); if (!plans().some(p => p.id === Number(d.plan_id))) throw bad('Choose a plan');
  const data = { name: String(d.name || '').trim(), slug: d.slug, country: d.country, contact_name: d.contact_name, email, phone: String(d.phone || '').slice(0, 30), password_hash: hashPassword(d.password), plan_id: Number(d.plan_id), cycle: d.cycle === 'year' ? 'year' : 'month', directory: !!d.directory, coupon: d.coupon };
  if (data.name.length < 2) throw bad('Enter the agency name'); if (!String(d.contact_name || '').trim()) throw bad('Enter your name');
  if (!live('email')) return res.json({ url: finish(data) }); // nothing to check the address with yet
  const t = token(18), code = digits(6); insert('signups', { token: t, email, data: JSON.stringify(data), code_hash: sha256(code), attempts: 0, expires_at: minutesFromNow(30) });
  mail(email, `${code} is your code for ${productName()}`, `Hello,\n\nYour code is ${code}. It works for 30 minutes.\n\nIf you did not ask for this, ignore this email.`);
  run("UPDATE platform_mail SET subject='Sign-up code', body='(code sent)' WHERE to_address=? AND subject LIKE '%is your code%'", email);
  res.json({ url: `/signup/code/${t}` });
});
site.get('/signup/code/:token', (req, res) => { const s = row('signups', 'WHERE token=? AND expires_at>?', req.params.token, now()); if (!s) return res.status(404).send(plain('This page has expired', 'Please sign up again.')); res.send(shell('Check your email', `<section class="wrap narrow"><h1>Check your email</h1><p>We sent a six-digit code to ${esc(s.email)}.</p><form class="form" data-post="/signup/code/${esc(s.token)}"><label class="full">Code<input name="code" required inputmode="numeric" pattern="\\d{6}" autocomplete="one-time-code"></label><button class="btn">Create my agency</button><p class="note full" role="status"></p></form></section>`, { bare: true })); });
site.post('/signup/code/:token', own, (req, res) => {
  const s = row('signups', 'WHERE token=? AND expires_at>?', req.params.token, now()); if (!s) throw bad('This page has expired. Please sign up again.'); if (s.attempts >= 6) throw new HttpError(429, 'Too many wrong codes. Please sign up again.');
  if (!safeEqual(sha256(String(req.body.code || '').trim()), s.code_hash)) { update('signups', s.id, { attempts: s.attempts + 1 }); throw bad('The code is not right'); }
  update('signups', s.id, { expires_at: now() }); const url = finish(JSON.parse(s.data)); run('DELETE FROM signups WHERE id=?', s.id); res.json({ url });
});
// Makes the agency and returns where to go. The link signs the new owner in once.
function finish(d) {
  const wait = conf().signup === 'approval', a = createAgency({ ...d, source: 'sign-up', status: wait ? 'pending' : 'trial' }, d.contact_name), c = readCoupon(d.coupon);
  if (c) { setAgency(a.id, { coupon_id: c.id, coupon_left: c.cycles || 1 }); run('UPDATE coupons SET used=COALESCE(used,0)+1 WHERE id=?', c.id); }
  const url = addressOf(a), k = conf();
  if (k.support_email) mail(k.support_email, `New agency: ${a.name}`, `${a.name} (${a.country}) signed up.${wait ? ' It is waiting for your approval.' : ''}\n\n${root.origin}/console/agencies/${a.id}`, a.id);
  if (wait) return '/signup/waiting';
  mail(a.email, `Welcome to ${productName()}`, `Hello ${a.contact_name},\n\n${a.name} is ready. Your address is:\n${url}\n\nSign in with ${a.email} and the password you chose. Your trial runs until ${fmtDate(a.trial_ends_at)}.`, a.id);
  return welcomeLink(a);
}
export function welcomeLink(a) { const t = token(24); inAgency(a, () => insert('otps', { kind: 'welcome', identifier: '1', code_hash: sha256(t), expires_at: minutesFromNow(10), attempts: 0 })); return `${addressOf(a)}/welcome?token=${t}`; }
site.get('/signup/waiting', (_req, res) => res.send(plain('Thank you', 'We look at every new agency before it opens. You will get an email when yours is ready.')));

// ── Find my agency ──────────────────────────────────────────────
site.get('/find', (_req, res) => res.send(shell('Sign in', `<section class="wrap narrow"><h1>Sign in</h1><p>Every agency has its own address. Type yours, or let us send it to you.</p><form class="form" data-post="/find"><label class="full">Your agency's address<span class="addr"><input name="slug" spellcheck="false" autocapitalize="none"><i>.${esc(root.host)}</i></span></label><p class="full or">or</p><label class="full">Your work email<input name="email" type="email" autocomplete="email"></label><button class="btn">Go on</button><p class="note full" role="status"></p></form></section>`)));
site.post('/find', own, (req, res) => {
  limit(`find:${clientIp(req)}`, 15, 900); const slug = String(req.body.slug || '').trim().toLowerCase(), email = normEmail(req.body.email);
  if (slug) { const a = row('agencies', "WHERE slug=? AND status<>'closed'", slug); if (!a) throw bad('No agency has this address'); return res.json({ url: addressOf(a) }); }
  if (!email) throw bad('Type your address or your email');
  if (!live('email')) return res.json({ message: 'We cannot send email yet. Ask your administrator for the address.' });
  const found = listAgencies().filter(a => !['closed', 'pending'].includes(a.status) && inAgency(a, () => row('users', 'WHERE lower(email)=? AND active=1', email)));
  if (found.length) mail(email, `Your agencies on ${productName()}`, `Hello,\n\nYou can sign in here:\n${found.map(a => `${a.name}: ${addressOf(a)}`).join('\n')}`);
  res.json({ message: 'If that address has an account, we have sent the link.' });
});

// ── Invoices ────────────────────────────────────────────────────
const inv = req => must(row('subscriptions', 'WHERE token=?', String(req.params.token)), 'Invoice');
site.get('/pay/:token', async (req, res) => {
  let i = inv(req), problem = ''; if (req.query.return && i.status !== 'paid') { try { i = await checkInvoice(i); } catch (e) { problem = e.message; } }
  const a = get('agencies', i.agency_id), k = conf(), c = co(), paid = i.status === 'paid', online = canPayOnline(i.currency), m = v => esc(money(v, i.currency, 2)), tr = (l, v, cl = '') => `<tr class="${cl}"><td>${l}</td><td>${v}</td></tr>`;
  res.send(shell(`Invoice ${i.ref}`, `<section class="wrap inv"><div class="paper"><div class="ihead"><div><h1>${paid ? 'Receipt' : 'Invoice'} ${esc(i.ref)}</h1><p>${fmtDate(i.created_at)}</p></div><p class="state ${paid ? 'good' : i.status === 'void' ? '' : 'warn'}">${{ paid: 'Paid', due: `Due ${fmtDate(i.due_date)}`, checking: 'Payment being checked', void: 'Cancelled' }[i.status]}</p></div><div class="two"><p><b>From</b><br>${esc(k.legal_name || c.name)}${k.address ? `<br>${nl2br(k.address)}` : ''}${k.tax_no ? `<br>${esc(k.tax_no)}` : ''}</p><p><b>To</b><br>${esc(a.name)}<br>${esc(a.contact_name)}<br>${esc(a.country)}</p></div>
<table>${tr(`${esc(i.plan_name)} plan, ${i.cycle === 'year' ? 'yearly' : 'monthly'}${i.kind === 'upgrade' ? ' (difference for the days left)' : ''}<br><small>${fmtDate(i.period_from)} to ${fmtDate(i.period_to)}</small>`, m(i.amount))}${i.discount ? tr('Discount', `-${m(i.discount)}`) : ''}${i.tax ? tr(`${esc(i.tax_name || 'Tax')} ${i.tax_rate}%`, m(i.tax)) : ''}${tr('<b>Total</b>', `<b>${m(i.total)}</b>`, 'sum')}</table>${paid ? `<p class="note good">Paid on ${fmtDate(i.paid_at)}${i.method ? ` by ${esc(i.method)}` : ''}${i.reference ? ` (${esc(i.reference)})` : ''}.</p>` : ''}</div>
<aside>${problem ? `<p class="note bad">${esc(problem)}</p>` : ''}${req.query.failed || req.query.cancelled ? '<p class="note bad">The payment did not go through. Nothing was charged.</p>' : ''}${i.status === 'due' ? `${online ? `${online === 'test' ? '<div class="sandbox"><p><b>Test mode.</b> No payment service is connected, so this button marks the invoice paid and no money moves.</p></div>' : ''}<form data-post="/pay/${esc(i.token)}/checkout"><button class="btn pay">Pay ${m(i.total)}</button><p class="note" role="status"></p></form>` : ''}<h2>${online ? 'Or pay yourself' : 'How to pay'}</h2><p>${k.pay_instructions ? nl2br(k.pay_instructions) : 'Ask us for the bank or wallet details.'}</p><form class="form" data-post="/pay/${esc(i.token)}/proof"><label class="full">Paid with<input name="method" placeholder="Bank, bKash, eSewa" required></label><label class="full">Transaction number<input name="reference" required></label><button class="btn ghost">I have paid</button><p class="note full" role="status"></p></form>` : i.status === 'checking' ? '<p>We have your transaction number and will confirm the payment soon.</p>' : ''}<p><button class="btn ghost" data-print>Print or save as PDF</button></p><p><a href="${esc(addressOf(a))}/plan">Back to ${esc(a.name)}</a></p></aside></section>`, { bare: true }));
});
site.post('/pay/:token/checkout', own, async (req, res) => { limit(`pay:${clientIp(req)}`, 20, 600); res.json(await startCheckout(inv(req))); });
site.post('/pay/:token/proof', own, (req, res) => { limit(`proof:${clientIp(req)}`, 10, 3600); const i = sendProof(inv(req), req.body || {}), k = conf(); if (k.support_email) mail(k.support_email, `Check a payment: ${i.ref}`, `${get('agencies', i.agency_id).name} says ${money(i.total, i.currency)} was paid by ${i.method}, transaction ${i.reference}.\n\n${root.origin}/console/invoices`, i.agency_id); res.json({ message: 'Thank you. We will check it and confirm by email.', reload: true }); });
// The payment page posts back here. Only the gateway itself is believed, on the page it lands on.
site.all('/pay/:token/return', (req, res) => { const i = inv(req), w = ['return', 'failed', 'cancelled'].find(x => x in req.query) || 'return'; res.redirect(303, `/pay/${i.token}?${w}=1`); });

for (const k of ['terms', 'privacy']) site.get(`/${k}`, (_req, res, next) => (conf()[k] ? res.send(text(k === 'terms' ? 'Terms' : 'Privacy', conf()[k])) : next()));
site.get('/robots.txt', (_req, res) => res.type('text').send(`User-agent: *\nAllow: /$\nDisallow: /pay\nDisallow: /console\nSitemap: ${root.origin}/sitemap.xml\n`));
site.get('/sitemap.xml', (_req, res) => res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${root.origin}/</loc></url></urlset>`));
// Only the console and shared files go on from here. Nothing on this address may reach an agency's pages.
site.use((req, res, next) => (/^\/(console|img|static|vendor|assets)(\/|$)|^\/(icon[\w-]*\.(svg|png)|manifest\.webmanifest|sw\.js|favicon\.ico)$/.test(req.path) ? next() : res.status(404).send(plain('Page not found', 'Check the address, or go back to the first page.'))));
