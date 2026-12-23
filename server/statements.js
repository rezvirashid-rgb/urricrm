// The statement a company gets, as a PDF. Used by the office and by the company's own login.
import { statement } from './companies.js';
import { renderPdf } from './pdf.js';
import { sendBuffer } from './files.js';

export async function sendStatement(res, id, month) {
  const s = statement(id, month), n = v => (v ? v.toLocaleString('en-US') : '');
  sendBuffer(res, await renderPdf('table', null, { title: `Statement of account: ${s.company}`, sub: `${s.month} · all amounts in ${s.currency}`, header: ['Date', 'Reference', 'Details', 'Charged', 'Paid', 'Balance'], data: [['', '', 'Owed at the start', '', '', n(s.opening) || '0'], ...s.lines.map(l => [l.date, l.ref, l.text, n(l.charge), n(l.paid), n(l.balance) || '0']), ['', '', 'Owed at the end', n(s.charged), n(s.received), n(s.closing) || '0']] }), `statement-${s.month}.pdf`, 'application/pdf', true);
}
