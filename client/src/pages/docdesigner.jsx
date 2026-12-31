// Arrange the parts of a printed document and watch the PDF change.
import './designer.css';
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { ArrowUp, ArrowDown, GripVertical, Trash2, Plus, Lock } from 'lucide-react';
import { useApi, post, put, run, t, human } from '../lib.jsx';
import { Btn, Page, Card, Load } from '../ui.jsx';
import { arrangeBlocks, storeBlocks, MAX_TEXTS } from 'shared/docblocks.js';

export default function DocDesigner() {
  const { id } = useParams(), s = useApi(`/r/doc_templates/${id}`);
  return <Load s={s}>{x => <Designer key={x.id} tpl={x} reload={s.reload} />}</Load>;
}
function Designer({ tpl, reload }) {
  const [list, setList] = useState(() => arrangeBlocks(tpl.type, tpl.blocks)), [drag, setDrag] = useState(null), [dirty, setDirty] = useState(false);
  const [v, setV] = useState(0), [problem, setProblem] = useState('');
  const change = next => { setList(next); setDirty(true); };
  const move = (from, to) => { if (to < 0 || to >= list.length) return; const next = [...list]; next.splice(to, 0, ...next.splice(from, 1)); change(next); };
  const edit = (i, patch) => change(list.map((x, n) => (n === i ? { ...x, ...patch } : x)));
  const add = () => { const free = [1, 2, 3, 4, 5, 6, 7, 8, 9].find(n => !list.some(x => x.id === `text:${n}`)); change([...list, { id: `text:${free}`, label: 'Your text', title: '', text: '', hidden: false }]); };
  // wait until the person stops typing before drawing again
  const draft = JSON.stringify(storeBlocks(list));
  useEffect(() => { const i = setTimeout(() => post('/doc-preview', { id: tpl.id, blocks: JSON.parse(draft) }).then(() => { setProblem(''); setV(n => n + 1); }, e => setProblem(e.message)), 600); return () => clearTimeout(i); }, [draft, tpl.id]);
  const src = v ? `/api/doc-preview?v=${v}` : '';
  const save = () => run(() => put(`/r/doc_templates/${tpl.id}`, { blocks: storeBlocks(list) }), 'Saved').then(x => { if (x) { setDirty(false); reload(); } });
  return <Page title={tpl.name} back="/documents?tab=templates" sub={<span>{t(human(tpl.type))}</span>}
    actions={<><Btn onClick={() => change(arrangeBlocks(tpl.type, []))}>Normal layout</Btn><Btn kind="primary" disabled={!dirty} onClick={save}>Save</Btn></>}>
    <div className="designer">
      <Card title="Parts, top to bottom">
        <p className="muted">{t('Drag a part, or use the arrows. Parts with a lock are always printed.')}</p>
        <ul className="simple blocklist">{list.map((x, i) => <li key={x.id} draggable onDragStart={() => setDrag(i)} onDragOver={ev => { ev.preventDefault(); if (drag !== null && drag !== i) { move(drag, i); setDrag(i); } }} onDragEnd={() => setDrag(null)}>
          <span className="row1"><GripVertical size={16} aria-hidden />
            {x.need ? <Lock size={14} aria-label={t('Always printed')} /> : <input type="checkbox" checked={!x.hidden} aria-label={`${t('Print')} ${t(x.label)}`} onChange={e => edit(i, { hidden: !e.target.checked })} />}
            <b className={x.hidden ? 'muted' : ''}>{x.text !== undefined ? x.title || t(x.label) : t(x.label)}</b>
            <span className="acts"><Btn sm kind="quiet" icon={ArrowUp} title={`${t('Move up')}: ${t(x.label)}`} disabled={!i} onClick={() => move(i, i - 1)} /><Btn sm kind="quiet" icon={ArrowDown} title={`${t('Move down')}: ${t(x.label)}`} disabled={i === list.length - 1} onClick={() => move(i, i + 1)} />{x.text !== undefined && <Btn sm kind="quiet" icon={Trash2} title="Remove" onClick={() => change(list.filter((_, n) => n !== i))} />}</span>
          </span>
          {x.text !== undefined && <span className="owntext"><input type="text" value={x.title} maxLength={80} placeholder={t('Heading')} aria-label={t('Heading')} onChange={e => edit(i, { title: e.target.value })} /><textarea rows={3} value={x.text} maxLength={2000} placeholder={t('Your text')} aria-label={t('Your text')} onChange={e => edit(i, { text: e.target.value })} /></span>}
        </li>)}</ul>
        {list.filter(x => x.text !== undefined).length < MAX_TEXTS && <Btn sm icon={Plus} onClick={add}>Add your own text</Btn>}
      </Card>
      <Card title="Preview">
        {problem ? <p className="bad" role="alert">{problem}</p> : <>
          <p className="muted">{t('Shown on your newest record. Nothing is sent.')} {src && <a href={src} target="_blank" rel="noreferrer">{t('Open in a new tab')}</a>}</p>
          {src && <iframe className="pdfview" title={t('Preview')} src={`${src}#navpanes=0&view=FitH`} />}
        </>}
      </Card>
    </div>
  </Page>;
}
