// Real, openly licensed starting data for every installation: currencies, destinations, visa checklists
// and a directory of real hotels, tour operators and airlines. No rates, stars or contracts are made up here.
import fs from 'node:fs';
import path from 'node:path';
import { insert, rows, setting } from '../db.js';

export const COUNTRY = { BD: ['Bangladesh', 'BDT'], NP: ['Nepal', 'NPR'], IN: ['India', 'INR'], TH: ['Thailand', 'THB'], MY: ['Malaysia', 'MYR'], SG: ['Singapore', 'SGD'], AE: ['United Arab Emirates', 'AED'], SA: ['Saudi Arabia', 'SAR'], QA: ['Qatar', 'QAR'], ID: ['Indonesia', 'IDR'], MV: ['Maldives', 'USD'], LK: ['Sri Lanka', 'LKR'], BT: ['Bhutan', 'BTN'], VN: ['Vietnam', 'VND'], CN: ['China', 'CNY'], TR: ['Türkiye', 'TRY'], EG: ['Egypt', 'EGP'], JP: ['Japan', 'JPY'], KR: ['South Korea', 'KRW'], GB: ['United Kingdom', 'GBP'], AU: ['Australia', 'AUD'], US: ['United States', 'USD'] };

// Taka for one unit, market rates of 22 December 2026. Settings can refresh them.
const CURRENCIES = [['BDT', 'Bangladeshi Taka', '৳', 1], ['NPR', 'Nepalese Rupee', 'रू', 0.845077], ['USD', 'US Dollar', '$', 125.145823], ['INR', 'Indian Rupee', '₹', 1.352757], ['THB', 'Thai Baht', '฿', 3.667148], ['MYR', 'Malaysian Ringgit', 'RM', 29.915772], ['SGD', 'Singapore Dollar', 'S$', 96.171823], ['AED', 'UAE Dirham', 'AED', 34.076466], ['SAR', 'Saudi Riyal', 'SAR', 33.37222], ['QAR', 'Qatari Riyal', 'QAR', 34.38072], ['KWD', 'Kuwaiti Dinar', 'KWD', 401.363577], ['OMR', 'Omani Rial', 'OMR', 325.13333], ['BHD', 'Bahraini Dinar', 'BHD', 332.834636], ['IDR', 'Indonesian Rupiah', 'Rp', 0.00679], ['MVR', 'Maldivian Rufiyaa', 'MVR', 8.102812], ['LKR', 'Sri Lankan Rupee', 'LKR', 0.375172], ['BTN', 'Bhutanese Ngultrum', 'BTN', 1.352757], ['VND', 'Vietnamese Dong', '₫', 0.004793], ['CNY', 'Chinese Yuan', 'CN¥', 18.657437], ['TRY', 'Turkish Lira', 'TRY', 2.431606], ['EGP', 'Egyptian Pound', 'EGP', 2.319673], ['JPY', 'Japanese Yen', '¥', 0.774547], ['KRW', 'South Korean Won', '₩', 0.093477], ['GBP', 'British Pound', '£', 159.704419], ['EUR', 'Euro', '€', 133.725173], ['AUD', 'Australian Dollar', 'A$', 81.141136], ['CAD', 'Canadian Dollar', 'C$', 87.131732]];

// name, country, region, latitude, longitude, photo, description, shown first
const PLACES = [
  ["Cox's Bazar", 'BD', 'South Bangladesh', 21.4272, 92.0058, 'coxs-bazar', 'A long sandy beach on the Bay of Bengal, with hills behind it and Inani to the south.', 1],
  ["Saint Martin's Island", 'BD', 'South Bangladesh', 20.6237, 92.3234, 'saint-martins', 'A small coral island reached by ship, with coconut palms and quiet evenings.'],
  ['Sylhet', 'BD', 'North-east Bangladesh', 24.8949, 91.8687, 'sylhet', 'Ratargul swamp forest, the clear water of Lala Khal and green hills near the border.', 1],
  ['Sreemangal', 'BD', 'North-east Bangladesh', 24.3065, 91.7296, 'sreemangal', 'Tea estates, quiet lakes and the Lawachara forest.'],
  ['Sundarbans', 'BD', 'South-west Bangladesh', 21.9497, 89.1833, 'sundarbans', 'The largest mangrove forest, seen from a boat: deer, birds and tidal creeks.', 1],
  ['Dhaka', 'BD', 'Central Bangladesh', 23.8103, 90.4125, 'dhaka', 'Old Dhaka, Ahsan Manzil, river boats at Sadarghat and very good food.'],
  ['Chattogram', 'BD', 'South-east Bangladesh', 22.3569, 91.7832, 'chattogram', 'Port city and the way to Kaptai lake, Rangamati and Bandarban.'],
  ['Kathmandu', 'NP', 'Central Nepal', 27.7172, 85.324, 'kathmandu', 'Boudhanath stupa, old palace squares and mountain views from the valley rim.', 1],
  ['Pokhara', 'NP', 'West Nepal', 28.2096, 83.9856, 'pokhara', 'Phewa lake, sunrise over the Annapurna range and easy walks.', 1],
  ['Chitwan', 'NP', 'South Nepal', 27.5291, 84.3542, 'chitwan', 'Rhinos, river life and forest walks in Nepal\'s first national park.'],
  ['Everest Region', 'NP', 'East Nepal', 27.8069, 86.714, 'everest', 'Sherpa villages, high trails and the monastery at Tengboche.'],
  ['Kolkata', 'IN', 'East India', 22.5726, 88.3639, 'kolkata', 'Medical visits, shopping, theatre and the Victoria Memorial.'],
  ['Delhi', 'IN', 'North India', 28.6139, 77.209, 'delhi', 'Mughal monuments, markets and the gateway to Agra and Jaipur.'],
  ['Bangkok', 'TH', 'South East Asia', 13.7563, 100.5018, 'bangkok', 'The Grand Palace, river evenings and shopping.', 1],
  ['Pattaya', 'TH', 'South East Asia', 12.9236, 100.8825, 'pattaya', 'Beaches two hours from Bangkok and boats to Koh Larn.'],
  ['Phuket', 'TH', 'South East Asia', 7.8804, 98.3923, 'phuket', 'Limestone islands, warm water and day trips to Phi Phi.'],
  ['Kuala Lumpur', 'MY', 'South East Asia', 3.139, 101.6869, 'kuala-lumpur', 'The Petronas Towers, Batu Caves and halal food everywhere.', 1],
  ['Langkawi', 'MY', 'South East Asia', 6.35, 99.8, 'langkawi', 'Island beaches and the Sky Bridge above the forest.'],
  ['Singapore', 'SG', 'South East Asia', 1.3521, 103.8198, 'singapore', 'Marina Bay, gardens and family parks.'],
  ['Bali', 'ID', 'South East Asia', -8.4095, 115.1889, 'bali', 'Lake temples, rice terraces and sunset at Tanah Lot.', 1],
  ['Hanoi', 'VN', 'South East Asia', 21.0278, 105.8342, 'hanoi', 'The old quarter and cruises among the islands of Halong Bay.'],
  ['Ho Chi Minh City', 'VN', 'South East Asia', 10.8231, 106.6297, 'ho-chi-minh-city', 'Busy streets, markets and trips to the Mekong delta.'],
  ['Maldives', 'MV', 'Indian Ocean', 4.1755, 73.5093, 'maldives', 'Coral islands and rooms over the lagoon.', 1],
  ['Colombo', 'LK', 'South Asia', 6.9271, 79.8612, 'colombo', 'Evenings on Galle Face Green and the road to the south coast.'],
  ['Kandy', 'LK', 'South Asia', 7.2906, 80.6337, 'kandy', 'The Temple of the Tooth, the lake and the hill-country train.'],
  ['Thimphu and Paro', 'BT', 'South Asia', 27.4712, 89.6339, 'bhutan', 'Monasteries on the cliffs, wooden bridges and clear air.'],
  ['Makkah', 'SA', 'Middle East', 21.3891, 39.8579, 'makkah', 'The Holy Mosque, for Umrah and Hajj travellers.', 1],
  ['Madinah', 'SA', 'Middle East', 24.5247, 39.5692, 'madinah', 'The Prophet\'s Mosque and the historic sites around the city.'],
  ['Dubai', 'AE', 'Middle East', 25.2048, 55.2708, 'dubai', 'The marina, the desert and a skyline by the sea.', 1],
  ['Abu Dhabi', 'AE', 'Middle East', 24.4539, 54.3773, 'abu-dhabi', 'The Sheikh Zayed Grand Mosque and island parks.'],
  ['Doha', 'QA', 'Middle East', 25.2854, 51.531, 'doha', 'The Corniche, Souq Waqif and museum stops between flights.'],
  ['Istanbul', 'TR', 'Europe and Asia', 41.0082, 28.9784, 'istanbul', 'The Blue Mosque, the Bosphorus and the Grand Bazaar.'],
  ['Cairo', 'EG', 'North Africa', 30.0444, 31.2357, 'cairo', 'The pyramids of Giza and the old city.'],
  ['Guangzhou', 'CN', 'East Asia', 23.1291, 113.2644, 'guangzhou', 'Trade fairs, wholesale markets and the Canton Tower.'],
  ['Kunming', 'CN', 'East Asia', 25.0389, 102.7183, 'kunming', 'Mild weather, temples and the Stone Forest.'],
  ['Tokyo', 'JP', 'East Asia', 35.6762, 139.6503, 'tokyo', 'Senso-ji temple, neon streets and day trips to Mount Fuji.'],
  ['Seoul', 'KR', 'East Asia', 37.5665, 126.978, 'seoul', 'Palaces, markets and four clear seasons.'],
  ['London', 'GB', 'Europe', 51.5074, -0.1278, 'london', 'Museums, the Thames and visits to family.'],
  ['Sydney', 'AU', 'Oceania', -33.8688, 151.2093, 'sydney', 'The harbour, the Opera House and the Blue Mountains.'],
  ['New York', 'US', 'North America', 40.7128, -74.006, 'new-york', 'The Statue of Liberty, Broadway and visits to family.']
];
const SPOT = { "Male and nearby islands": 'Maldives' };

// Rules change often, so each row is only a starting checklist and says so. No fees are given.
const CHECK = 'Starting checklist, December 2026. Rules change: confirm the visa type, fee and documents with the embassy or its visa centre before you quote.';
const BASIC = ['Passport valid for 6 months or more', 'Recent photo, white background', 'Return ticket', 'Hotel booking', 'Bank statement, last 6 months'], WORK = ['Job letter or trade licence', 'Leave letter from employer'], ARRIVE = ['Passport valid for 6 months or more', 'Return ticket', 'Hotel booking', 'Proof of funds'];
const VISAS = [ // passport, country, how, documents
  ['Bangladeshi', 'MV', 'Free on arrival, up to 30 days', [...ARRIVE, 'IMUGA traveller declaration']], ['Bangladeshi', 'NP', 'On arrival', ['Passport valid for 6 months or more', 'Photo', 'Return ticket', 'Hotel booking']], ['Bangladeshi', 'BT', 'Entry permit, with a daily Sustainable Development Fee', [...ARRIVE, 'Travel insurance', 'Tour plan']], ['Bangladeshi', 'LK', 'Online travel authorisation (ETA)', ARRIVE],
  ...['TH', 'MY', 'ID', 'VN'].map(c => ['Bangladeshi', c, 'Visa or e-visa before travel', [...BASIC, ...WORK]]), ...['IN', 'SG', 'CN', 'AE', 'QA', 'TR', 'EG', 'JP', 'KR', 'GB', 'AU', 'US'].map(c => ['Bangladeshi', c, 'Visa before travel', [...BASIC, ...WORK]]), ['Bangladeshi', 'SA', 'Umrah or tourist visa', ['Passport valid for 6 months or more', 'Recent photo, white background', 'NID copy', 'Vaccination record, as asked by the Saudi authorities', 'Return ticket', 'Hotel booking in Makkah and Madinah']],
  ['Nepali', 'IN', 'No visa needed', ['Passport or citizenship certificate; a passport is needed for some flights']], ['Nepali', 'MV', 'Free on arrival, up to 30 days', [...ARRIVE, 'IMUGA traveller declaration']], ['Nepali', 'BD', 'On arrival or before travel', ARRIVE], ['Nepali', 'LK', 'Online travel authorisation (ETA)', ARRIVE], ['Nepali', 'BT', 'Entry permit, with a daily Sustainable Development Fee', [...ARRIVE, 'Travel insurance', 'Tour plan']],
  ...['TH', 'VN'].map(c => ['Nepali', c, 'E-visa before travel', [...BASIC, ...WORK]]), ...['MY', 'ID', 'SG', 'CN', 'AE', 'QA', 'SA', 'TR', 'EG', 'JP', 'KR', 'GB', 'AU', 'US'].map(c => ['Nepali', c, 'Visa before travel', [...BASIC, ...WORK]])
];

export const takaFor = code => CURRENCIES.find(c => c[0] === code)?.[3];

export function seedStarter({ demo = false, directory = true } = {}) {
  const base = setting('company').base_currency, per = takaFor(base) || 1;
  for (const [code, name, symbol, rate] of CURRENCIES) insert('currencies', { code, name, symbol, rate: code === base ? 1 : Number((rate / per).toPrecision(8)), active: true });
  const tax = 'Sample rule. Ask your accountant which rate applies before you switch it on.';
  insert('tax_rules', { name: 'VAT 15%', type: 'VAT', region: 'Bangladesh', rate: 15, scope: 'domestic', applies_to: 'packages', active: demo, notes: tax });
  insert('tax_rules', { name: 'VAT 13%', type: 'VAT', region: 'Nepal', rate: 13, scope: 'domestic', applies_to: 'packages', active: demo, notes: tax });
  // Services sold on their own: the visa fee and the fare are passed on, so the tax is on our charge only.
  for (const [region, rate] of [['Bangladesh', 15], ['Nepal', 13]]) { for (const t of ['visa', 'flight']) insert('tax_rules', { name: `VAT ${rate}% on our charge`, type: 'VAT', region, rate, scope: 'all', applies_to: t, tax_on: 'charge', active: demo, notes: tax }); insert('tax_rules', { name: `VAT ${rate}%`, type: 'VAT', region, rate, scope: 'domestic', applies_to: 'hotel', tax_on: 'price', active: demo, notes: tax }); }
  const dest = {}; for (const [name, cc, region, lat, lng, photo, description, featured] of PLACES) dest[name] = insert('destinations', { name, country: COUNTRY[cc][0], region, lat, lng, image: `/img/${photo}.jpg`, description, featured: !!featured }).id;
  for (const [nationality, cc, visa_type, documents] of VISAS) insert('visa_requirements', { country: COUNTRY[cc][0], nationality, visa_type, documents, currency: base, notes: CHECK });
  if (!directory) return { destinations: dest };
  const L = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'data/listings.json'), 'utf8')), kind = { h: 'Hotel', t: 'Travel agency', a: 'Airline' };
  for (const [k, cc, place, name, mobile, email, website, address, lat, lng] of L.rows) {
    const [country, currency] = COUNTRY[cc], city = SPOT[place] ? 'Male' : place, base = { name, email, website, address, lat, lng, active: true, source: L.source, checked_on: L.checked_on };
    const s = insert('suppliers', { ...base, type: kind[k], mobile, city, country, currency, status: 'Directory listing', contacts: [], preferred: false, notes: '' });
    if (k === 'h') insert('hotels', { ...base, phone: mobile, city, destination_id: dest[SPOT[place] || place], supplier_id: s.id, amenities: [], photos: [], contacts: [], preferred: false, weekend_nights: ['BD', 'SA', 'QA', 'EG', 'MV'].includes(cc) ? [4, 5] : [5, 6], check_in_time: '14:00', check_out_time: '12:00' });
  }
  return { destinations: dest, suppliers: L.rows.length, hotels: rows('hotels').length };
}
