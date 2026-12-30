import fs from 'node:fs';
export { money, symbol } from '../shared/money.js';
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const nl2br = s => esc(s).replace(/\r?\n/g, '<br>');
export const linkify = html => html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
export const safeUrl = u => (/^(https?:\/\/|\/(?!\/))/i.test(String(u || '')) ? String(u) : '');
export const color = (c, d = '#4902bc') => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : d);
export const fmtDate = (d, lang = 'en') => (d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString({ en: 'en-GB', hi: 'hi-IN', bn: 'bn-BD', ne: 'ne-NP', es: 'es-ES', fr: 'fr-FR' }[lang] || 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const fmtDateTime = d => (d ? `${fmtDate(d)}, ${new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '');
export const stripHtml = h => String(h || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>|<\/li>|<\/h[1-6]>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n{3,}/g, '\n\n').trim();
// Photos that come with the CRM are openly licensed. Their authors must be named wherever customers see them.
export const PHOTO_CREDITS = JSON.parse(fs.readFileSync(new URL('./assets/img/credits.json', import.meta.url), 'utf8'));
const creditOf = Object.fromEntries(PHOTO_CREDITS.map(c => [c.file, c]));
export const creditsIn = html => [...new Set([...String(html || '').matchAll(/\/img\/([\w-]+\.jpg)/g)].map(m => m[1]))].map(f => creditOf[f]).filter(Boolean);
export const creditHtml = c => `<a href="${esc(c.source)}" rel="noopener">${esc(c.title)}</a> by ${esc(c.by)}, <a href="${esc(c.licence_url)}" rel="noopener license">${esc(c.licence)}</a>`;
// Parts of the public pages that growth.js fills in. Empty when an agency does not have that feature.
export const extra = {};
