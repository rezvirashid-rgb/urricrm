// The agency's own fields: which records can have them, which kinds there are, and a small safe formula.
// A formula is arithmetic over other fields. It is read by the parser below and is never run as program code.

export const FIELD_ENTITIES = [['queries', 'Queries'], ['customers', 'Customers'], ['bookings', 'Bookings'], ['quotes', 'Quotations'], ['travellers', 'Travellers'], ['suppliers', 'Vendors'], ['agents', 'B2B agents'], ['tasks', 'Tasks'], ['tickets', 'Tickets'], ['visa_applications', 'Visa applications']];
export const FIELD_TYPES = [['text', 'Text'], ['area', 'Long text'], ['number', 'Number'], ['money', 'Money'], ['date', 'Date'], ['select', 'Choice'], ['tags', 'Several choices'], ['bool', 'Yes or no'], ['tel', 'Phone'], ['email', 'Email'], ['url', 'Web link'], ['ref', 'Linked record'], ['calc', 'Calculated']];
// Records whose form can be rearranged.
export const FORMS = ['queries', 'customers', 'travellers', 'suppliers', 'agents', 'tasks', 'tickets', 'visa_applications'];
export const LINKABLE = [['customers', 'Customer'], ['suppliers', 'Vendor'], ['agents', 'B2B agent'], ['hotels', 'Hotel'], ['users', 'Staff member'], ['bookings', 'Booking']];

// Numbers, field names, + - * /, brackets, min, max, round, abs. Anything else is refused.
export function parseFormula(text) {
  const src = String(text || ''); if (!src.trim()) throw new Error('Write a formula'); if (src.length > 200) throw new Error('The formula is too long');
  const tokens = []; const re = /\s*(?:(\d+(?:\.\d+)?)|([a-z_][a-z0-9_]*)|([-+*/(),]))/iy;
  let at = 0;
  while (at < src.trimEnd().length) { re.lastIndex = at; const m = re.exec(src); if (!m) throw new Error(`Not allowed in a formula: ${src.slice(at).trim().slice(0, 10)}`); tokens.push(m[1] !== undefined ? { n: Number(m[1]) } : m[2] !== undefined ? { w: m[2].toLowerCase() } : { o: m[3] }); at = re.lastIndex; }
  let i = 0, depth = 0; const peek = o => tokens[i]?.o === o, take = o => { if (!peek(o)) throw new Error('The formula is not complete'); i++; }, names = new Set();
  const FN = { min: Math.min, max: Math.max, round: Math.round, abs: Math.abs };
  const sum = () => { let a = product(); while (peek('+') || peek('-')) { const o = tokens[i++].o, x = a, y = product(); a = o === '+' ? v => x(v) + y(v) : v => x(v) - y(v); } return a; };
  const product = () => { let a = one(); while (peek('*') || peek('/')) { const o = tokens[i++].o, x = a, y = one(); a = o === '*' ? v => x(v) * y(v) : v => { const d = y(v); return d ? x(v) / d : 0; }; } return a; };
  const one = () => {
    if (++depth > 30) throw new Error('The formula is too deep');
    const t = tokens[i++]; let r;
    if (!t) throw new Error('The formula is not complete');
    if (t.n !== undefined) r = () => t.n;
    else if (t.o === '-') { const x = one(); r = v => -x(v); }
    else if (t.o === '(') { r = sum(); take(')'); }
    else if (t.w && peek('(')) {
      if (!Object.hasOwn(FN, t.w)) throw new Error(`Unknown function: ${t.w}`);
      i++; const args = [sum()]; while (peek(',')) { i++; args.push(sum()); } take(')'); r = v => FN[t.w](...args.map(a => a(v)));
    } else if (t.w) { names.add(t.w); r = v => Number(Object.hasOwn(v, t.w) ? v[t.w] : 0) || 0; }
    else throw new Error('The formula is not complete');
    depth--; return r;
  };
  const root = sum(); if (i !== tokens.length) throw new Error('The formula has something left over');
  return { names: [...names], value: v => { const x = root(v); return Number.isFinite(x) ? Math.round(x * 100) / 100 : 0; } };
}

const EMPTY = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
// One value checked against its definition. Returns what to keep, or throws with words for the person.
export function checkValue(def, v) {
  if (EMPTY(v)) return def.type === 'bool' ? false : null;
  const bad = why => { throw new Error(`${def.label}: ${why}`); };
  switch (def.type) {
    case 'number': case 'money': { const n = Number(v); if (!Number.isFinite(n)) bad('enter a number'); return n; }
    case 'date': if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) bad('enter a date'); return v;
    case 'select': if (!(def.options || []).includes(v)) bad('choose from the list'); return v;
    case 'tags': { const l = (Array.isArray(v) ? v : [v]).map(String); if (def.options?.length && l.some(x => !def.options.includes(x))) bad('choose from the list'); return l.slice(0, 30); }
    case 'bool': return v === true || v === 1 || v === 'true' || v === '1' || v === 'yes';
    case 'email': if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) bad('enter an email address'); return String(v).slice(0, 200);
    case 'url': if (!/^https?:\/\/[^\s<>"]+$/i.test(v)) bad('enter a link that starts with http'); return String(v).slice(0, 500);
    case 'tel': if (!/^[+\d][\d\s()-]{4,20}$/.test(v)) bad('enter a phone number'); return String(v);
    case 'ref': { const n = Number(v); if (!Number.isInteger(n) || n < 1) bad('choose a record'); return n; }
    default: return String(v).slice(0, def.type === 'area' ? 4000 : 500);
  }
}
