// Arrange the public website: order the parts, add your own words and pictures, check the draft, then publish.
import './designer.css';
import { useEffect, useState } from 'react';
import { ArrowUp, ArrowDown, GripVertical, Trash2, Plus, Lock } from 'lucide-react';
import { useApi, get, put, post, del, run, t, dateTime } from '../lib.jsx';
import { Btn, Card, Load, Field, confirm, f } from '../ui.jsx';
import { arrangeBlocks, storeBlocks, WEB_PAGES, MAX_TEXTS } from 'shared/docblocks.js';

export default function WebDesigner() {
  const [name, setName] = useState('home'), s = useApi(`/web-layout/${name}`);
  return <>
    <div className="subtabs" role="group" aria-label={t('Page')}>{WEB_PAGES.map(([k, l]) => <Btn key={k} sm kind={k === name ? 'primary' : ''} aria-pressed={k === name} onClick={() => setName(k)}>{l}</Btn>)}</div>
    <Load s={s}>{d => <Designer key={name} name={name} data={d} reload={s.reload} />}</Load>
  </>;
}
const own = x => x.text !== undefined || x.image !== undefined;
function Designer({ name, data, reload }) {
  const type = `web:${name}`, [list, setList] = useState(() => arrangeBlocks(type, (data.draft || data.published)?.content.blocks)), [drag, setDrag] = useState(null);
  const [changes, setChanges] = useState(0), [v, setV] = useState(1), [problem, setProblem] = useState('');
  const change = next => { setList(next); setChanges(n => n + 1); };
  const move = (from, to) => { if (to < 0 || to >= list.length) return; const next = [...list]; next.splice(to, 0, ...next.splice(from, 1)); change(next); };
  const edit = (i, patch) => change(list.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const add = kind => { const n = [1, 2, 3, 4, 5, 6, 7, 8, 9].find(n => !list.some(x => x.id === `${kind}:${n}`)); change([...list, kind === 'text' ? { id: `text:${n}`, label: 'Your text', title: '', text: '' } : { id: `picture:${n}`, label: 'Your picture', title: '', image: '' }]); };
  const url = `/web-layout/${name}`;
  // the draft is kept as you work; visitors see nothing until you publish
  useEffect(() => { if (!changes) return; const i = setTimeout(() => put(url, { blocks: storeBlocks(list) }).then(() => { setProblem(''); setV(n => n + 1); }, e => setProblem(e.message)), 600); return () => clearTimeout(i); }, [changes]);
  const publish = () => run(() => post(`${url}/publish`, { blocks: storeBlocks(list) }), 'Published').then(x => x && reload());
  const usual = async () => { if (await confirm('Go back to the usual page?', 'Your draft and published layout are set aside. They stay in the history.', 'Go back') && await run(() => del(url), 'Saved')) { change(arrangeBlocks(type, [])); reload(); } };
  const restore = h => run(() => get(`/web-versions/${h.id}`)).then(x => x && change(arrangeBlocks(type, x.content.blocks)));
  const src = `/api${url}/preview?v=${v}`, label = x => (own(x) ? x.title || t(x.label) : t(x.label));
  return <div className="designer">
    <Card title="Parts, top to bottom">
      <p className="mute">{t(name === 'home' ? 'Drag a part, or use the arrows. Untick a part to leave it off the page.' : 'These parts sit beside the price and booking box, which always stays. Parts with a lock are always shown.')}</p>
      <ul className="simple blocklist">{list.map((x, i) => <li key={x.id} draggable onDragStart={e => { if (/INPUT|TEXTAREA/.test(e.target.tagName)) return e.preventDefault(); setDrag(i); }} onDragOver={e => { e.preventDefault(); if (drag !== null && drag !== i) { move(drag, i); setDrag(i); } }} onDragEnd={() => setDrag(null)}>
        <span className="row1"><GripVertical size={16} aria-hidden />
          {x.need ? <Lock size={14} aria-label={t('Always shown')} /> : <input type="checkbox" checked={!x.hidden} aria-label={`${t('Show')} ${label(x)}`} onChange={e => edit(i, { hidden: !e.target.checked })} />}
          <b className={x.hidden ? 'mute' : ''}>{label(x)}</b>
          <span className="acts"><Btn sm kind="quiet" icon={ArrowUp} title={`${t('Move up')}: ${label(x)}`} disabled={!i} onClick={() => move(i, i - 1)} /><Btn sm kind="quiet" icon={ArrowDown} title={`${t('Move down')}: ${label(x)}`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)} />{own(x) && <Btn sm kind="quiet" icon={Trash2} title={`${t('Remove')}: ${label(x)}`} onClick={() => change(list.filter((_, n) => n !== i))} />}</span>
        </span>
        {name === 'home' && x.id === 'hero' && !x.hidden && <details className="owntext"><summary>{t('Banner words and picture')}</summary>
          <input value={x.heading || ''} maxLength={80} placeholder={t('Heading')} aria-label={t('Banner heading')} onChange={e => edit(i, { heading: e.target.value })} /><textarea rows={2} value={x.intro || ''} maxLength={300} placeholder={t('Short introduction')} aria-label={t('Short introduction')} onChange={e => edit(i, { intro: e.target.value })} />
          <Field f={f('picture', 'Banner picture', 'image')} value={x.picture} onChange={p => edit(i, { picture: p || '' })} /><p className="mute">{t('Leave empty to use the usual words and picture.')}</p></details>}
        {own(x) && <span className="owntext"><input value={x.title} maxLength={80} placeholder={t('Heading')} aria-label={t('Heading')} onChange={e => edit(i, { title: e.target.value })} />
          {x.text !== undefined ? <textarea rows={3} value={x.text} maxLength={2000} placeholder={t('Your text')} aria-label={t('Your text')} onChange={e => edit(i, { text: e.target.value })} /> : <Field f={f('image', 'Picture', 'image')} value={x.image} onChange={p => edit(i, { image: p || '' })} />}</span>}
      </li>)}</ul>
      {list.filter(own).length < MAX_TEXTS && <p><Btn sm icon={Plus} onClick={() => add('text')}>Add your own text</Btn> <Btn sm icon={Plus} onClick={() => add('picture')}>Add a picture</Btn></p>}
      <p><Btn kind="primary" onClick={publish}>Publish</Btn> <Btn onClick={usual}>Usual layout</Btn></p>
      {data.history.length > 0 && <details><summary>{t('Earlier versions')}</summary><ul className="simple">{data.history.map(h => <li key={h.id}>{t('Version')} {h.version} · {dateTime(h.updated_at)} {h.status === 'published' && <b>{t('live')}</b>} <Btn sm kind="quiet" onClick={() => restore(h)}>Use this one</Btn></li>)}</ul></details>}
    </Card>
    <Card title="Preview">
      {problem ? <p className="bad" role="alert">{problem}</p> : <><p className="mute">{t('Your draft. Visitors see it after you publish.')} <a href={src} target="_blank" rel="noreferrer">{t('Open in a new tab')}</a></p>
        <iframe className="pdfview" title={t('Preview')} sandbox="allow-same-origin" src={src} /></>}
    </Card>
  </div>;
}
