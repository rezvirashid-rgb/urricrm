import { money as fmtMoney, shortMoney, group } from '../../shared/money.js';
import { keep, recall, forgetDevice } from './offline.js';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { t } from './i18n.js';
import { featureOf } from '../../shared/plans.js';
import { sensitive } from '../../shared/sensitive.js';

// ── Server calls ────────────────────────────────────────────────
export class ApiError extends Error { constructor(msg, status, body) { super(msg); this.status = status; this.body = body || {}; } }
export const qs = o => { const p = new URLSearchParams(); for (const [k, v] of Object.entries(o || {})) if (v !== undefined && v !== null && v !== '') p.set(k, typeof v === 'object' ? JSON.stringify(v) : v); const s = p.toString(); return s ? `?${s}` : ''; };
let askAgain = null; export const onAskAgain = fn => { askAgain = fn; };
// Downloads are plain links, so a risky one is checked before the browser follows it.
if (typeof document !== 'undefined') document.addEventListener('click', async e => {
  const a = e.target.closest?.('a[href^="/api/"]'), path = a?.getAttribute('href').slice(4);
  if (!a || a.dataset.ok || !askAgain || path.startsWith('/portal/') || !sensitive('GET', path)) return;
  e.preventDefault(); e.stopPropagation();
  try { await api('GET', '/auth/confirmed'); } catch { return; }
  const again = document.createElement('a'); again.href = a.getAttribute('href'); again.download = ''; again.dataset.ok = '1'; document.body.append(again); again.click(); again.remove();
}, true);
// A save whose answer was lost keeps its one-time key, so pressing Save again cannot record it twice.
const unsure = new Map(), fresh = () => Array.from(crypto.getRandomValues(new Uint32Array(3)), n => n.toString(36)).join('');
const signature = (path, body) => path + (body instanceof FormData ? JSON.stringify([...body].map(([k, v]) => [k, v.name ? [v.name, v.size] : v])) : JSON.stringify(body));
let build;
function newerBuild(r) { const b = r.headers.get('x-build'); if (!b) return; if (build && build !== b) window.dispatchEvent(new Event('new-build')); build ||= b; }
export async function api(method, path, body, { background, base = '/api' } = {}) {
  const form = body instanceof FormData, sig = method === 'POST' ? signature(base + path, body) : null, key = sig && (unsure.get(sig) || fresh());
  if (base === '/api' && path === '/auth/logout') forgetDevice();
  const lost = () => { if (!sig) return false; unsure.set(sig, key); return true; };
  let r; try { r = await fetch(base + path, { method, headers: { 'X-Requested-With': 'fetch', ...(key ? { 'X-Once': key } : {}), ...(background ? { 'X-Background': '1' } : {}), ...(body && !form ? { 'Content-Type': 'application/json' } : {}) }, body: form ? body : body ? JSON.stringify(body) : undefined }); } catch {
    const kept = method === 'GET' && base === '/api' && recall(path); if (kept) return kept;
    throw new ApiError(t(lost() ? 'The connection dropped. Press the button again: it will not be recorded twice.' : 'The server cannot be reached. Check that the CRM is running.'), 0);
  }
  newerBuild(r); if (sig) { if ([502, 503, 504].includes(r.status)) lost(); else unsure.delete(sig); }
  const j = await r.json().catch(() => ({}));
  if (r.status === 403 && j.code === 'confirm' && base === '/api' && askAgain && await askAgain()) return api(method, path, body, { background, base });
  if (!r.ok) { if (r.status === 401 && base === '/api') { forgetDevice(); window.dispatchEvent(new Event('signed-out')); } if (r.status === 402 && j.code === 'suspended' && base === '/api') window.dispatchEvent(new Event('me-changed')); if (['change_password', 'setup_2fa'].includes(j.code)) window.dispatchEvent(new CustomEvent('must', { detail: j.code })); throw new ApiError(j.error || 'Something went wrong', r.status, j); }
  if (method === 'GET' && base === '/api') keep(path, j);
  return j;
}
export const get = (p, o) => api('GET', p, null, o), post = (p, b = {}, o) => api('POST', p, b, o), put = (p, b, o) => api('PUT', p, b, o), del = p => api('DELETE', p);

// Loads a path, keeps the old data while refreshing, and reloads when one of the live events arrives.
export function useApi(path, { on, every, base } = {}) {
  const [s, set] = useState({ data: null, error: null, loading: !!path }), seq = useRef(0), cur = useRef(path);
  const load = useCallback(async quiet => {
    if (!path) return set({ data: null, error: null, loading: false }); const n = ++seq.current; if (!quiet) set(x => ({ ...x, loading: true, error: null }));
    try { const data = await api('GET', path, null, { background: quiet === 'bg', base }); if (n === seq.current) set({ data, error: null, loading: false }); return data; } catch (e) { if (n === seq.current) set(x => ({ data: quiet ? x.data : null, error: quiet ? x.error : e, loading: false })); }
  }, [path, base]);
  useEffect(() => { if (cur.current?.split('?')[0] !== path?.split('?')[0]) set({ data: null, error: null, loading: !!path }); cur.current = path; load(); }, [load, path]);
  const key = [].concat(on || []).join();
  useEffect(() => { if (!key) return; let tm; const f = () => { clearTimeout(tm); tm = setTimeout(() => load('bg'), 400); }; key.split(',').forEach(e => window.addEventListener(`live:${e}`, f)); return () => { clearTimeout(tm); key.split(',').forEach(e => window.removeEventListener(`live:${e}`, f)); }; }, [key, load]);
  useEffect(() => { if (!every) return; const i = setInterval(() => load('bg'), every); return () => clearInterval(i); }, [every, load]);
  return { ...s, reload: () => load(true), setData: d => set(x => ({ ...x, data: typeof d === 'function' ? d(x.data) : d })) };
}
const LIVE = ['notification', 'message', 'query', 'booking', 'activity', 'call', 'incoming_call', 'call_answer', 'replying', 'chat', 'presence'];
export function useLive() {
  useEffect(() => { const es = new EventSource('/api/stream'); for (const e of LIVE) es.addEventListener(e, m => { let d = {}; try { d = JSON.parse(m.data); } catch { /* ignore */ } window.dispatchEvent(new CustomEvent(`live:${e}`, { detail: d })); }); return () => es.close(); }, []);
}
export const useEvent = (name, fn) => { const f = useRef(fn); f.current = fn; useEffect(() => { const h = e => f.current(e.detail); window.addEventListener(name, h); return () => window.removeEventListener(name, h); }, [name]); };

// ── Signed-in person ────────────────────────────────────────────
export const Me = createContext(null);
export const useMe = () => meOf(useContext(Me));
export function meOf(m) {
  if (!m) return null; const u = m.user;
  const admin = u.permissions === '*', off = feature => (!!m.plan?.features && !m.plan.features.includes(feature)) || !!m.features_off?.includes(feature);
  return { ...m, admin, has: x => !off(x), can: (mod, a = 'view') => !(featureOf(mod) && off(featureOf(mod))) && (admin || !!u.permissions?.[mod]?.includes(a)), sees: g => admin || !(u.hidden_fields || []).includes(g), userName: id => m.users.find(x => x.id === id)?.name };
}

// ── Messages at the bottom of the screen ────────────────────────
export const toast = (text, kind = 'ok', undo) => window.dispatchEvent(new CustomEvent('toast', { detail: { text: t(text), kind, undo, id: Math.random() } }));
// Says what was moved and offers to put it back.
export const moved = (text, undo) => toast(text, 'ok', undo);
export const oops = e => toast(e?.message || String(e), 'bad');
// Runs an action, shows the result, and returns undefined when it failed.
export const run = async (fn, done) => { try { const r = await fn(); if (done) toast(typeof done === 'function' ? done(r) : done); return r ?? true; } catch (e) { oops(e); return undefined; } };

// ── Formatting ──────────────────────────────────────────────────
const loc = () => ({ bn: 'bn-BD', ne: 'ne-NP', hi: 'hi-IN', es: 'es', fr: 'fr' }[document.documentElement.lang] || 'en-GB');
let base = 'BDT'; export const setBase = c => { base = c; };
export const baseCurrency = () => base;
export const money = (v, c = base, digits) => { if (v === null || v === undefined || v === '') return ''; const n = Number(v); return fmtMoney(n, c || base, digits ?? (Number.isInteger(Math.round(n * 100) / 100) || Math.abs(n) >= 1000 ? 0 : 2)); };
export const exact = (v, c) => { const n = Math.round((Number(v) || 0) * 100) / 100; return v === null || v === undefined || v === '' ? '' : fmtMoney(n, c || base, Number.isInteger(n) ? 0 : 2); };
export const short = v => shortMoney(v, base);
export const num = v => (v === null || v === undefined || v === '' ? '' : group(v, base, { maximumFractionDigits: 2 }));
const D = v => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T12:00:00`) : new Date(v));
export const date = (v, o) => (v ? D(v).toLocaleDateString(loc(), o || { day: 'numeric', month: 'short', year: 'numeric' }).replaceAll(' ', '\u00a0') : '');
export const dayMonth = v => date(v, { day: 'numeric', month: 'short' });
export const time = v => (v ? D(v).toLocaleTimeString(loc(), { hour: '2-digit', minute: '2-digit' }) : '');
export const dateTime = v => (v ? `${date(v)}, ${time(v)}` : '');
export const range = (a, b) => (!a ? '' : !b || a === b ? date(a) : `${dayMonth(a)} – ${date(b)}`);
export const ago = v => { if (!v) return ''; const s = (Date.now() - new Date(v)) / 1000, a = Math.abs(s), r = new Intl.RelativeTimeFormat(loc(), { numeric: 'auto', style: 'short' }), sg = s < 0 ? 1 : -1; if (a < 45) return t('now'); if (a < 3600) return r.format(sg * Math.round(a / 60), 'minute'); if (a < 86400) return r.format(sg * Math.round(a / 3600), 'hour'); if (a < 86400 * 14) return r.format(sg * Math.round(a / 86400), 'day'); return date(v); };
export const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const addDays = (d, n) => { const x = D(d); x.setDate(x.getDate() + n); return localDate(x); };
export const daysTo = d => Math.round((D(d) - D(localDate())) / 864e5);
export const toLocalInput = v => { if (!v) return ''; const d = new Date(v); return `${localDate(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
export const duration = s => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');
export const list = v => (Array.isArray(v) ? v.join(', ') : v || '');
export const human = s => { const x = String(s ?? '').replace(/[_.]/g, ' '); return x.charAt(0).toUpperCase() + x.slice(1); };
export const wa = (num, text) => `https://wa.me/${String(num || '').replace(/\D/g, '')}${text ? `?text=${encodeURIComponent(text)}` : ''}`;
export const download = u => { const a = document.createElement('a'); a.href = u; a.download = ''; document.body.append(a); a.click(); a.remove(); };
export const copy = async s => { try { await navigator.clipboard.writeText(s); toast('Copied'); } catch { window.prompt(t('Copy this'), s); } };
export { t };

// Click-to-call from anywhere: call({ number, query_id, customer_id, booking_id, name, channel })
export const call = d => window.dispatchEvent(new CustomEvent('dial', { detail: d }));
