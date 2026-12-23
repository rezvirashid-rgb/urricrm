// How money is written, shared by the server, the app and PDFs.
// Taka and rupees are grouped in lakhs (12,34,567); everything else in thousands.
const SYMBOLS = { BDT: '৳', NPR: 'रू ', USD: '$', EUR: '€', GBP: '£', INR: '₹', JPY: '¥', CNY: 'CN¥', KRW: '₩', THB: '฿', SGD: 'S$', AUD: 'A$', CAD: 'C$' };
const LAKH = new Set(['BDT', 'NPR', 'INR', 'BTN']);
export const inLakhs = c => LAKH.has(c);
export const symbol = c => SYMBOLS[c] || `${c || ''} `;
export const group = (n, c, o) => new Intl.NumberFormat(inLakhs(c) ? 'en-IN' : 'en-US', o).format(n); // 'en-IN' is only the name of the lakh grouping
export function money(n, c, digits) {
  const v = Number(n) || 0, d = digits ?? (Math.abs(v % 1) > 0.004 ? 2 : 0);
  return `${v < 0 ? '-' : ''}${symbol(c)}${group(Math.abs(v), c, { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}
export function shortMoney(v, c) {
  const n = Math.abs(v || 0), f = x => group(x, c, { maximumFractionDigits: 1 }), s = v < 0 ? '-' : '';
  if (inLakhs(c)) return s + (n >= 1e7 ? `${f(n / 1e7)} Cr` : n >= 1e5 ? `${f(n / 1e5)} L` : n >= 1e3 ? `${f(n / 1e3)}K` : f(n));
  return s + (n >= 1e6 ? `${f(n / 1e6)}M` : n >= 1e3 ? `${f(n / 1e3)}K` : f(n));
}
