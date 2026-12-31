// The lists opened last stay readable on this device when the network drops. Passport, ID, bank,
// health and similar details are never kept, the copy lasts half a day, and signing out clears it.
const KEEP = /^\/(auth\/me$|r\/(customers|queries|bookings|tasks|suppliers|hotels|packages|itineraries|quotes)(\?|$))/;
const PRIVATE = /passport|id_no|tax_no|bank|health|medical|dob|anniversary|password|secret|token|vapid/i;
const PRE = 'off:', HOURS = 12, MOST = 25;
const keys = () => Object.keys(localStorage).filter(k => k.startsWith(PRE));
export const forgetDevice = () => keys().forEach(k => localStorage.removeItem(k));
const read = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
export function keep(path, data) {
  if (!KEEP.test(path)) return;
  try {
    if (path === '/auth/me') {
      // another person, or someone from support looking in: nothing of the earlier copy stays
      if (data.plan?.support) return forgetDevice();
      const was = read(PRE + path); if (was && was.data.user.id !== data.user.id) forgetDevice();
    } else if (!localStorage.getItem(`${PRE}/auth/me`)) return;
    const text = JSON.stringify({ at: Date.now(), data }, (k, v) => (PRIVATE.test(k) ? undefined : v)); if (text.length > 150000) return;
    localStorage.setItem(PRE + path, text);
    const l = keys().filter(k => k !== `${PRE}/auth/me`).sort((a, b) => read(a).at - read(b).at); while (l.length > MOST) localStorage.removeItem(l.shift());
  } catch { /* the device is full or storage is switched off */ }
}
export function recall(path) {
  const x = read(PRE + path); if (!x || Date.now() - x.at > HOURS * 3600000) return null;
  window.dispatchEvent(new CustomEvent('from-device', { detail: x.at })); return x.data;
}
