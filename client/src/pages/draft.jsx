// "Describe it": an AI draft that opens in the editor, to be checked and saved by a person.
import { Sparkles } from 'lucide-react';
import { useApi, post, run, t } from '../lib.jsx';
import { Btn, ask, f } from '../ui.jsx';

export default function Describe({ kind, example, onDraft }) {
  const s = useApi('/ai/drafts'); if (!s.data) return null;
  const go = () => ask({ title: 'Describe it', fields: [f('words', 'What do you want?', 'area', { req: 1, rows: 4, hint: `${t('For example:')} ${t(example)}` })] })
    .then(x => x && run(() => post(`/ai/drafts/${kind}`, x))).then(d => d && onDraft(d));
  return <Btn sm icon={Sparkles} disabled={!s.data.connected} onClick={go}>{s.data.connected ? 'Describe it' : 'Describe it (needs your Claude key)'}</Btn>;
}
