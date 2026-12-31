// Look of this device: light, dark or whatever the device uses, roomy or compact lists and text size.
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const read = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
export const look = () => ({ theme: read('theme', 'auto'), density: read('density', 'roomy'), text: read('text', 'normal') });
export function apply() {
  const { theme, density, text } = look(), h = document.documentElement;
  h.dataset.theme = theme === 'auto' ? (dark.matches ? 'dark' : 'light') : theme;
  h.dataset.density = density; h.dataset.text = text;
}
export function setLook(k, v) { try { localStorage.setItem(k, v); } catch { /* private window: lasts until closed */ } apply(); }
dark.addEventListener('change', apply);
