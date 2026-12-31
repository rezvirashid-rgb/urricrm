// The parts of each printed document, in their normal order. "1" marks a part that may be moved but never hidden:
// who the document is for, prices, tax and totals. The logo line at the top and the footer stay where they are.
export const DOC_BLOCKS = {
  quote: [['title', 'Trip name', 0], ['details', 'Who and when', 1], ['price', 'Price, tax and total', 1], ['plan', 'Day-by-day plan', 0], ['inclusions', 'What is included', 0], ['exclusions', 'What is not included', 0], ['terms', 'Terms', 0], ['notes', 'Notes', 0]],
  itinerary: [['title', 'Trip name', 0], ['details', 'Who and when', 1], ['plan', 'Days and prices', 1], ['inclusions', 'What is included', 0], ['exclusions', 'What is not included', 0], ['terms', 'Terms', 0], ['consultant', 'Your consultant', 0]],
  invoice: [['details', 'Billed to and dates', 1], ['lines', 'Lines, tax and total', 1], ['rate', 'Exchange rate', 1], ['schedule', 'Payment schedule', 0], ['bank', 'Bank details', 0], ['notes', 'Notes', 0], ['terms', 'Terms', 0]],
  voucher: [['service', 'Service and QR code', 1], ['details', 'Guest and booking details', 1], ['address', 'Hotel address', 0], ['notes', 'Notes for the guest', 0], ['fine', 'Small print', 0]],
  // the public website, arranged the same way
  'web:home': [['hero', 'Banner', 0], ['trips', 'Trips with search', 0], ['one', 'Single services', 0], ['plan', 'Plan my trip form', 0]],
  'web:package': [['highlights', 'Highlights', 0], ['days', 'Day by day', 0], ['photos', 'Photos and videos', 0], ['included', 'Included and not included', 0], ['visa', 'Visa', 0], ['cancellation', 'Changes and cancellation', 1], ['reviews', 'Guest reviews', 0]]
};
export const WEB_PAGES = [['home', 'Home page'], ['package', 'Trip pages']];
const picture = src => (/^\/(media\/\d+|img\/[\w/-]+\.(png|jpe?g|webp))$/.test(String(src || '')) ? String(src) : '');
export const MAX_TEXTS = 6;
const isText = (id, type) => /^text:[1-9]$/.test(id) || (type.startsWith('web:') && /^picture:[1-9]$/.test(id));
const isOwn = b => b.text !== undefined || b.image !== undefined;

// Takes a saved layout and returns every part once, in order. Unknown parts are dropped, missing ones return to their
// normal place, and a required part is never hidden.
export function arrangeBlocks(type, saved) {
  const known = new Map((DOC_BLOCKS[type] || []).map(([id, label, need]) => [id, { id, label, need }]));
  const out = [], seen = new Set();
  for (const b of Array.isArray(saved) ? saved : []) {
    const id = String(b?.id || ''); if (seen.has(id)) continue;
    const banner = type === 'web:home' && id === 'hero';
    if (known.has(id)) out.push({ ...known.get(id), hidden: !known.get(id).need && !!b.hidden, ...(banner ? { heading: String(b.heading || '').slice(0, 80), intro: String(b.intro || '').slice(0, 300), picture: picture(b.picture) } : {}) });
    else if (isText(id, type) && out.filter(isOwn).length < MAX_TEXTS) out.push(id.startsWith('text') ? { id, label: 'Your text', title: String(b.title || '').slice(0, 80), text: String(b.text || '').slice(0, 2000), hidden: !!b.hidden } : { id, label: 'Your picture', title: String(b.title || '').slice(0, 80), image: picture(b.image), hidden: !!b.hidden });
    else continue;
    seen.add(id);
  }
  let at = 0;
  for (const [id] of DOC_BLOCKS[type] || []) {
    if (seen.has(id)) { at = out.findIndex(x => x.id === id) + 1; continue; }
    out.splice(at++, 0, { ...known.get(id), hidden: false });
  }
  return out;
}
// What is kept in the database.
export const storeBlocks = list => list.map(({ id, hidden, title, text, image, heading, intro, picture }) => ({ id, ...(hidden ? { hidden: true } : {}), ...(text !== undefined ? { title, text } : {}), ...(image !== undefined ? { title, image } : {}), ...(heading ? { heading } : {}), ...(intro ? { intro } : {}), ...(picture ? { picture } : {}) }));
