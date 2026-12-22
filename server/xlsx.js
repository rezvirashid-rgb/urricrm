// Small XLSX and CSV reader / writer, enough for imports and report exports.
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { esc, stripHtml } from './html.js';
import { bad } from './core.js';

const col = i => { let s = ''; for (i++; i; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s; return s; };
const colIndex = ref => [...ref.replace(/\d/g, '')].reduce((a, c) => a * 26 + c.charCodeAt(0) - 64, 0) - 1;
const clean = s => esc(String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''));

export function writeXlsx(header, data, sheet = 'Report') {
  const cell = (v, c, r, st) => (typeof v === 'number' && Number.isFinite(v) ? `<c r="${col(c)}${r}"${st ? ` s="${st}"` : ''}><v>${v}</v></c>` : v === null || v === undefined || v === '' ? '' : `<c r="${col(c)}${r}" t="inlineStr"${st ? ` s="${st}"` : ''}><is><t xml:space="preserve">${clean(v)}</t></is></c>`);
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${header.map((h, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(45, Math.max(10, String(h).length + 3, ...data.slice(0, 100).map(r => String(r[i] ?? '').length + 2)))}" customWidth="1"/>`).join('')}</cols><sheetData>${[header, ...data].map((r, i) => `<row r="${i + 1}">${r.map((v, c) => cell(v, c, i + 1, i ? 0 : 1)).join('')}</row>`).join('')}</sheetData></worksheet>`;
  const f = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${clean(sheet).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0"/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': xml
  };
  return Buffer.from(zipSync(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, strToU8(v)]))));
}
function readXlsx(buf) {
  let total = 0;
  const z = unzipSync(new Uint8Array(buf), { filter: f => { total += f.originalSize; if (total > 100e6) throw bad('This workbook is too large'); return /^xl\/(sharedStrings|worksheets\/sheet\d+|workbook)/.test(f.name); } });
  const text = s => stripHtml(s.replace(/<rPh[\s\S]*?<\/rPh>/g, ''));
  const shared = z['xl/sharedStrings.xml'] ? [...strFromU8(z['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(t => text(t[1])).join('')) : [];
  const name = Object.keys(z).filter(k => k.startsWith('xl/worksheets/')).sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  if (!name) throw bad('No worksheet found in this file');
  return [...strFromU8(z[name]).matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map(r => {
    const out = [];
    for (const m of r[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const t = m[2].match(/t="(\w+)"/)?.[1], v = m[3]?.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      out[colIndex(m[1])] = t === 's' ? shared[+v] : t === 'inlineStr' ? [...(m[3] || '').matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(x => text(x[1])).join('') : v === undefined ? '' : text(v);
    }
    return Array.from(out, x => x ?? '');
  });
}
export function parseCsv(s) {
  const out = [[]]; let cur = '', q = false;
  s = s.replace(/^\ufeff/, '');
  const sep = (s.split('\n')[0].match(/;/g) || []).length > (s.split('\n')[0].match(/,/g) || []).length ? ';' : s.split('\n')[0].includes('\t') ? '\t' : ',';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
    else if (c === '"') q = true;
    else if (c === sep) { out.at(-1).push(cur); cur = ''; }
    else if (c === '\n') { out.at(-1).push(cur.replace(/\r$/, '')); cur = ''; out.push([]); }
    else cur += c;
  }
  out.at(-1).push(cur);
  return out.filter(r => r.some(x => String(x).trim()));
}
export function readTable(file) {
  const table = /\.xlsx$/i.test(file.originalname) ? readXlsx(file.buffer) : /\.(csv|txt)$/i.test(file.originalname) ? parseCsv(file.buffer.toString('utf8')) : null;
  if (!table) throw bad('Use an .xlsx or .csv file');
  const [header = [], ...data] = table.filter(r => r.some(x => String(x).trim()));
  return { header: header.map(h => String(h).trim()), rows: data };
}
// Excel stores dates as day numbers; people type them in many shapes.
export function toDate(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Math.round((Number(s) - 25569) * 864e5)).toISOString().slice(0, 10);
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/); if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/); if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(s); return Number.isNaN(+d) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
