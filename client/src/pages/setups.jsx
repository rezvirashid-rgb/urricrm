// Start from a ready-made setup, or carry your own to another agency.
import { useState } from 'react';
import { Download } from 'lucide-react';
import { useApi, get, post, run, t } from '../lib.jsx';
import { Btn, Card, Load, Modal } from '../ui.jsx';

export default function Setups() {
  const s = useApi('/setups/packs'), [open, setOpen] = useState(null);
  const look = (title, body) => run(() => post('/setups/preview', body)).then(x => x && setOpen({ title, body, items: x.items }));
  const save = () => run(() => get('/setups/export')).then(x => { if (!x) return; const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(x, null, 2)], { type: 'application/json' })); a.download = 'agency-setup.json'; a.click(); URL.revokeObjectURL(a.href); });
  const file = async e => { const x = e.target.files[0]; e.target.value = ''; if (!x) return; let setup = null; try { setup = x.size < 900000 ? JSON.parse(await x.text()) : null; } catch { /* not JSON */ } look(x.name, { setup }); };
  return <>
    <Card title="Ready-made setups">
      <p className="mute">{t('A starting point for your kind of work. It only adds. Nothing you have is changed or removed.')}</p>
      <Load s={s}>{l => <ul className="simple">{l.map(p => <li key={p.key}><span><b>{t(p.name)}</b><br /><small className="mute">{t(p.about)}</small></span><Btn sm aria-label={`${t('See what it adds')}: ${t(p.name)}`} onClick={() => look(p.name, { pack: p.key })}>See what it adds</Btn></li>)}</ul>}</Load>
    </Card>
    <Card title="Your own setup">
      <p className="mute">{t('Fields, lists, forms, views, dashboards, reports, templates, workflows and dropdown words. No customers, staff or keys.')}</p>
      <p><Btn icon={Download} onClick={save}>Copy to a file</Btn></p>
      <label>{t('Load a setup file')} <input type="file" accept="application/json,.json" onChange={file} /></label>
    </Card>
    {open && <Preview {...open} close={() => setOpen(null)} />}
  </>;
}
function Preview({ title, body, items, close }) {
  const [done, setDone] = useState(null), [busy, setBusy] = useState(false), fresh = items.filter(x => !x.skip), old = items.length - fresh.length;
  const apply = async () => { setBusy(true); const x = await run(() => post('/setups/apply', body), 'Added'); setBusy(false); if (x) setDone(x); };
  return <Modal wide title={title} onClose={close} foot={done ? <Btn kind="primary" onClick={() => window.location.reload()}>Done</Btn> : <Btn kind="primary" disabled={busy || !fresh.length} onClick={apply}>Add these</Btn>}>
    {done ? <><p role="status">{done.added.length} {t('added')}. {done.skipped} {t('left as they were')}.</p>{done.failed.map(x => <p key={x} className="bad">{x}</p>)}</>
      : <>{!fresh.length && <p>{t('You already have everything in this setup.')}</p>}
        <ul className="simple">{fresh.map(x => <li key={x.group + x.name}><span><small className="mute">{t(x.group)}</small><br />{x.name}</span></li>)}</ul>
        {old > 0 && <p className="mute">{old} {t('are already there or cannot be added, and stay as they are.')}</p>}</>}
  </Modal>;
}
