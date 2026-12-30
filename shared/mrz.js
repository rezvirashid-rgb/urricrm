// The two machine-readable lines at the foot of a passport (ICAO 9303, TD3). Everything is read on this device or server:
// no picture and no passport number is sent to anyone else. A wrong check digit means a mistyped or misread line.
const NATIONS = { BGD: 'Bangladeshi', NPL: 'Nepali', IND: 'Indian', PAK: 'Pakistani', LKA: 'Sri Lankan', BTN: 'Bhutanese', MDV: 'Maldivian', MMR: 'Myanmar', CHN: 'Chinese', THA: 'Thai', MYS: 'Malaysian', SGP: 'Singaporean', ARE: 'Emirati', SAU: 'Saudi', QAT: 'Qatari', OMN: 'Omani', KWT: 'Kuwaiti', TUR: 'Turkish', GBR: 'British', USA: 'American', CAN: 'Canadian', AUS: 'Australian', JPN: 'Japanese', KOR: 'South Korean' };
const worth = c => (c === '<' ? 0 : c >= '0' && c <= '9' ? Number(c) : c.charCodeAt(0) - 55);
export const checkDigit = s => [...s].reduce((a, c, i) => a + worth(c) * [7, 3, 1][i % 3], 0) % 10;

const date = (s, future, today) => {
  if (!/^\d{6}$/.test(s)) return '';
  const now = Number(today.slice(2, 4)), yy = Number(s.slice(0, 2));
  // A birth year later than this year was last century; a passport never runs more than a few decades ahead.
  const year = future ? (yy > now + 30 ? 1900 : 2000) + yy : (yy > now ? 1900 : 2000) + yy;
  const d = `${year}-${s.slice(2, 4)}-${s.slice(4, 6)}`;
  return Number.isNaN(Date.parse(d)) ? '' : d;
};

export function readMrz(text, today = new Date().toISOString().slice(0, 10)) {
  const lines = String(text || '').toUpperCase().split(/\n/).map(l => l.replace(/\s+/g, '').replace(/«/g, '<<')).filter(l => l.includes('<') || /^[A-Z0-9<]{40,}$/.test(l));
  const [a, b] = lines.slice(-2);
  if (!a || !b || a[0] !== 'P' || a.length < 30 || b.length !== 44 || !/^[A-Z0-9<]+$/.test(a + b)) return { error: 'Type or scan both lines at the foot of the photo page. The second line has 44 characters.' };
  const bad = [];
  const test = (part, digit, what) => { if (String(checkDigit(part)) !== digit) bad.push(what); };
  test(b.slice(0, 9), b[9], 'passport number'); test(b.slice(13, 19), b[19], 'date of birth'); test(b.slice(21, 27), b[27], 'expiry date');
  test(b.slice(0, 10) + b.slice(13, 20) + b.slice(21, 43), b[43], 'whole line');
  if (bad.length) return { error: `These do not add up: ${bad.join(', ')}. Check the second line.` };
  const [last = '', first = ''] = a.slice(5).split('<<'), words = s => s.split('<').filter(Boolean).map(w => w[0] + w.slice(1).toLowerCase()).join(' ');
  const nation = b.slice(10, 13).replace(/</g, '');
  return {
    name: [words(first), words(last)].filter(Boolean).join(' '), passport_no: b.slice(0, 9).replace(/</g, ''), nationality: NATIONS[nation] || nation,
    dob: date(b.slice(13, 19), false, today), gender: b[20] === 'F' ? 'Female' : b[20] === 'M' ? 'Male' : 'Other', passport_expiry: date(b.slice(21, 27), true, today)
  };
}
