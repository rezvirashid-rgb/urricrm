// A preview of a document layout on a real, visible record. Nothing is saved: the draft is held in memory for the
// person who is designing it, until they close the screen or send the next one.
import express from 'express';
import { get, rows } from '../db.js';
import { need, can, canSee, bad, notFound, forbidden } from '../core.js';
import { ctx } from '../tenant.js';
import { renderPdf } from '../pdf.js';
import { sendBuffer } from '../files.js';
import { DOC_BLOCKS, arrangeBlocks, storeBlocks } from '../../shared/docblocks.js';

export const r = express.Router();
const drafts = () => (ctx().docDrafts ||= new Map()); // userId → template being designed
const NEEDS = { quote: ['quotes', 'quotes', 'quotation'], itinerary: ['itineraries', 'itineraries', 'itinerary'], invoice: ['finance', 'invoices', 'invoice'], voucher: ['bookings', 'booking_services', 'booked service'] };

// the newest record of this kind that this person may see
function sample(u, type) {
  const [mod, table, word] = NEEDS[type];
  if (!can(u, mod) && !(mod === 'finance' && can(u, 'bookings'))) throw forbidden(`Your role cannot open ${word}s, so there is nothing to preview with`);
  const seen = ['invoices', 'booking_services'].includes(table) ? x => canSee(u, 'bookings', x.booking_id) : x => canSee(u, table, x.id);
  const hit = rows(table, 'ORDER BY id DESC LIMIT 200').find(seen);
  if (!hit) throw notFound(`Add a ${word} first, then preview the design on it`);
  return hit.id;
}
r.post('/doc-preview', need('settings', 'edit'), (req, res) => {
  const t = get('doc_templates', req.body.id); if (!t) throw notFound('Template');
  if (!DOC_BLOCKS[t.type]) throw bad('This kind of document has no layout to design');
  drafts().set(req.user.id, { ...t, blocks: storeBlocks(arrangeBlocks(t.type, req.body.blocks)) });
  res.json({ ok: true });
});
r.get('/doc-preview', need('settings', 'edit'), async (req, res) => {
  const tpl = drafts().get(req.user.id); if (!tpl) throw notFound('Preview');
  const buf = await renderPdf(tpl.type, sample(req.user, tpl.type), { tpl });
  res.removeHeader('Content-Security-Policy'); res.set('Content-Security-Policy', "frame-ancestors 'self'"); res.set('Cache-Control', 'no-store'); // the browser's own PDF viewer draws it
  sendBuffer(res, buf, `preview-${tpl.type}.pdf`, 'application/pdf', true);
});
