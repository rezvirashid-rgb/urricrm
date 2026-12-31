// Look of this device: light, dark or whatever the device uses, roomy or compact lists, text size and accent colour.
// Every accent is dark enough for white text on it.
export const ACCENTS = [['agency', 'Agency colour'], ['teal', 'Teal'], ['blue', 'Blue'], ['green', 'Green'], ['rose', 'Rose'], ['orange', 'Orange'], ['slate', 'Slate']];
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const read = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
export const look = () => ({ theme: read('theme', 'auto'), density: read('density', 'roomy'), text: read('text', 'normal'), accent: read('accent', 'agency') });
export function apply() {
  const { theme, density, text, accent } = look(), h = document.documentElement;
  h.dataset.theme = theme === 'auto' ? (dark.matches ? 'dark' : 'light') : theme;
  h.dataset.density = density; h.dataset.text = text; h.dataset.accent = accent;
}
export function setLook(k, v) { try { localStorage.setItem(k, v); } catch { /* private window: lasts until closed */ } apply(); }
dark.addEventListener('change', apply);
