// Every word on a screen has Bangla and Nepali. A new text without them fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseAst } from 'rolldown/parseAst';
import { T, NE } from '../client/src/translations.js';
import BN from '../client/src/translations-bn.js';
import NEX from '../client/src/translations-ne.js';

const SRC = path.join(import.meta.dirname, '../client/src');
const Q = String.raw`(?:'((?:\\.|[^'\\\n])*)'|"((?:\\.|[^"\\\n])*)")`;
// How screen text is written: t('…'), a form field, a title or label, the content of a button or heading, a [key, 'Label'] pair.
const KINDS = [
  new RegExp(String.raw`(?<![\w.$])t\(\s*` + Q, 'g'),
  new RegExp(String.raw`(?<![\w.$])f\(\s*'[\w.]+'\s*,\s*` + Q, 'g'),
  new RegExp(String.raw`(?:title|label|empty|about|intro|yes|hint|placeholder|l)(?:=|:\s*)` + Q, 'g'),
  /<(?:Btn|h1|h2|h3|Empty|Badge)\b[^<>]*(?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}[^<>]*)*>([A-Z][^<>{}]*)<\//g,
  /\[\s*'[\w/-]*'\s*,\s*'([A-Z][^'\\\n]*)'/g,
];

// And every sentence anywhere in the screen code, wherever it is shown from (a message, a question, a card title).
function sentences(code, add) {
  (function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(walk);
    const s = n.type === 'JSXText' || (n.type === 'Literal' && typeof n.value === 'string') ? String(n.value).replace(/\s+/g, ' ').trim() : '';
    // a whole sentence, or a single word such as a month or a button
    if ((/^[A-Z][a-z’']*[ ,][^<>{}=]*[a-z]/.test(s) && !/[;=]/.test(s)) || /^[A-Z][a-z]+$/.test(s)) add(s);
    // and whatever is handed to t(), lower-case words included
    if (n.type === 'CallExpression' && n.callee.name === 't') (function given(a) {
      if (Array.isArray(a)) return a.forEach(given);
      if (a?.type === 'Literal' && typeof a.value === 'string' && /[a-z]/.test(a.value)) add(a.value);
      if (a?.type === 'ConditionalExpression') { given(a.consequent); given(a.alternate); }
      if (a?.type === 'LogicalExpression') { given(a.left); given(a.right); }
    })(n.arguments);
    for (const k in n) if (k !== 'type') walk(n[k]);
  })(parseAst(code, { lang: 'jsx' }));
}

function screenTexts() {
  const found = new Map();
  for (const file of fs.readdirSync(SRC, { recursive: true })) {
    if (!/\.jsx?$/.test(file) || /translations/.test(file)) continue;
    const code = fs.readFileSync(path.join(SRC, file), 'utf8');
    for (const re of KINDS) for (const m of code.matchAll(re)) {
      const v = (m[1] ?? m[2] ?? '').replace(/\\(.)/g, '$1').trim();
      // not text: addresses, emails, time zones, drawing paths, code words
      if (/[a-z]/.test(v) && !/^https?:|@|^[A-Z][a-z]+\/[A-Z]|^[MLHVCSQTAZ][\d .,-]/.test(v) && /^[A-Z0-9(“"]/.test(v)) found.set(v, file);
    }
    sentences(code, v => found.set(v, file));
  }
  return found;
}

test('every screen text has Bangla and Nepali', () => {
  const texts = screenTexts();
  assert.ok(texts.size > 3200, `only ${texts.size} texts found: is the search still right?`);
  const missing = [...texts].filter(([s]) => !(T[s]?.[1] || BN[s]) || !(NE[s] || NEX[s])).map(([s, file]) => `${file}: ${s}`);
  assert.deepEqual(missing, [], 'add these to translations-bn.js and translations-ne.js');
});

test('report names and the first-day checklist have Bangla and Nepali', () => {
  const read = f => fs.readFileSync(path.join(SRC, '../../server', f), 'utf8'), reports = read('reports.js');
  const labels = [...reports.matchAll(/R\('([^']+)', '([^']+)'/g)].flatMap(m => [m[1], m[2]]).concat([...reports.matchAll(/\bc\('[\w.]+', '([^']+)'/g), ...reports.matchAll(/note: '([^']+)'/g)].map(m => m[1]), [...read('routes/admin.js').matchAll(/^\s*\['([A-Z][^']+)', '([^']+)', '\/[^']*'/gm)].flatMap(m => [m[1], m[2]]));
  assert.ok(labels.length > 200);
  assert.deepEqual(labels.filter(s => !(T[s]?.[1] || BN[s]) || !(NE[s] || NEX[s])), []);
});

test('translations keep the same placeholders', () => {
  const marks = s => (s.match(/\{\{[^}]*\}\}|\{[A-Z]+\}/g) || []).sort().join();
  for (const all of [BN, NEX]) for (const [en, other] of Object.entries(all)) assert.equal(marks(other), marks(en), en);
});
