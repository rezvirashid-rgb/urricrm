// What the person should know about the connection and the app itself, on the staff screens and the portals.
import { useEffect, useState } from 'react';
import { dateTime, post, t } from './lib.jsx';

export function NetBar() {
  const [off, setOff] = useState(!navigator.onLine), [kept, setKept] = useState(null), [fresh, setFresh] = useState(false);
  useEffect(() => {
    const on = { online: () => { setOff(false); setKept(null); }, offline: () => setOff(true), 'from-device': e => setKept(e.detail), 'new-build': () => setFresh(true) };
    Object.entries(on).forEach(([k, f]) => window.addEventListener(k, f));
    return () => Object.entries(on).forEach(([k, f]) => window.removeEventListener(k, f));
  }, []);
  if (!off && !kept && !fresh) return null;
  return <div className="netbar" role="status">
    {(off || kept) && <span>{t(off ? 'You are offline.' : 'The server cannot be reached.')} {kept ? `${t('Showing what this device saved on')} ${dateTime(new Date(kept).toISOString())}.` : t('Changes cannot be saved until the connection returns.')}</span>}
    {fresh && !off && <span>{t('A new version is ready.')} <button type="button" className="linkbtn" onClick={() => window.location.reload()}>{t('Reload')}</button></span>}
  </div>;
}

// A screen that breaks is reported to the administrators: what failed and on which page, never what was on it.
const told = new Set();
export function report(error) {
  const message = String(error?.message || error || '').slice(0, 200);
  if (!message || told.has(message) || told.size >= 5 || error?.status !== undefined || /dynamically imported module|Importing a module|ResizeObserver/.test(message)) return;
  told.add(message); post('/screen-errors', { message, page: window.location.pathname }, { background: true }).catch(() => {});
}
window.addEventListener('error', e => report(e.error || e.message));
window.addEventListener('unhandledrejection', e => report(e.reason));
