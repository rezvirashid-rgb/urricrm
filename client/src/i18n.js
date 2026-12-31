// Interface language. English text is the key, so anything without a translation still reads well.
const I = { hi: 0, bn: 1, es: 2, fr: 3 }; let lang = 'en', words = null;
const extra = {}, EXTRA = { bn: () => import('./translations-bn.js'), ne: () => import('./translations-ne.js') }; // the full sets
export async function setLang(l) {
  if (l && l !== 'en' && !words) words = await import('./translations.js').catch(() => null); // without it, English shows
  if (EXTRA[l] && !extra[l]) extra[l] = (await EXTRA[l]().catch(() => null))?.default;
  lang = l || 'en'; document.documentElement.lang = lang;
}
export const t = s => (lang === 'en' || typeof s !== 'string' ? s : (lang === 'ne' ? words?.NE[s] : words?.T[s]?.[I[lang]]) || extra[lang]?.[s] || s);
