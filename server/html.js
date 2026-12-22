export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const nl2br = s => esc(s).replace(/\r?\n/g, '<br>');
export const linkify = html => html.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
export const safeUrl = u => (/^(https?:\/\/|\/(?!\/))/i.test(String(u || '')) ? String(u) : '');
export const color = (c, d = '#0f8b7f') => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : d);
const SYM = { INR: '₹', USD: '$', EUR: '€', GBP: '£', BDT: '৳', JPY: '¥', AED: 'AED ', THB: '฿', SGD: 'S$', AUD: 'A$', NPR: 'NPR ', LKR: 'LKR ' };
export const symbol = c => SYM[c] || `${c || ''} `;
export function money(n, cur, digits) {
  const v = Number(n) || 0, d = digits ?? (Math.abs(v % 1) > 0.004 ? 2 : 0);
  return `${v < 0 ? '-' : ''}${symbol(cur)}${Math.abs(v).toLocaleString(cur === 'INR' || cur === 'BDT' || cur === 'NPR' ? 'en-IN' : 'en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
export const fmtDate = (d, lang = 'en') => (d ? new Date(String(d).length === 10 ? d + 'T12:00:00' : d).toLocaleDateString({ en: 'en-GB', hi: 'hi-IN', bn: 'bn-BD', es: 'es-ES', fr: 'fr-FR' }[lang] || 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const fmtDateTime = d => (d ? `${fmtDate(d)}, ${new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : '');
export const stripHtml = h => String(h || '').replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/\n{3,}/g, '\n\n').trim();
