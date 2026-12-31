// Interface language. English text is the key, so anything without a translation still reads well.
const I = { hi: 0, bn: 1, es: 2, fr: 3 }; let lang = 'en', words = null;
export async function setLang(l) {
  if (l && l !== 'en' && !words) words = await import('./translations.js').catch(() => null); // without it, English shows
  lang = l || 'en'; document.documentElement.lang = lang;
}
export const t = s => (lang === 'en' || !words || typeof s !== 'string' ? s : lang === 'ne' ? words.NE[s] || s : words.T[s]?.[I[lang]] || s);
