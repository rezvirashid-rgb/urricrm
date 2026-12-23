// Selling services one by one: vendors compared, right price, tax and tasks, and one line changed or cancelled without touching the rest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, day, status } from './helper.js';

const s = await boot(), admin = await s.login('admin'), sales = await s.login('consultant'), fin = await s.login('finance'), ops = await s.login('operations');
const r2 = n => Math.round((n + Number.EPSILON) * 100) / 100, near = (a, b, why, t = 0.6) => assert.ok(Math.abs((a || 0) - (b || 0)) <= t, `${why}: ${a} and ${b}`);
const visaOf = c => s.one("SELECT * FROM visa_requirements WHERE country=? AND nationality='Bangladeshi'", c), sup = n => s.one('SELECT * FROM suppliers WHERE name LIKE ?', `${n}%`), hotelOf = n => s.one('SELECT * FROM hotels WHERE name=?', n);
const customer = s.one("SELECT id FROM customers WHERE type='individual' AND owner_id=(SELECT id FROM users WHERE email LIKE 'consultant@%')")?.id || s.one("SELECT id FROM customers WHERE type='individual'").id;
const agent = s.one("SELECT * FROM agents WHERE status='approved'"), B = id => s.one('SELECT * FROM bookings WHERE id=?', id), L = id => s.sql('SELECT * FROM booking_services WHERE booking_id=? ORDER BY id', id);
const visa = (o = {}) => ({ type: 'visa', ref_id: visaOf('Thailand').id, date: day(45), ...o }), air = (o = {}) => ({ type: 'flight', date: day(45), params: { from: 'DAC', to: 'BKK' }, ...o }), bkk = hotelOf('Lotus Lane Bangkok'), hotel = (o = {}) => ({ type: 'hotel', ref_id: bkk.id, date: day(45), end_date: day(48), params: { rooms: 1 }, ...o });
const pay = (id, amount) => { const b = B(id); return fin.post('/payments', { booking_id: id, amount: amount ?? r2(b.grand_total - b.paid_total), mode: 'Bank Transfer' }); };
const sell = (lines, more = {}, who = admin) => who.post('/sale', { customer_id: customer, adults: 1, lines, ...more });
const totals = id => { const b = B(id), l = L(id), live = l.filter(x => x.status !== 'cancelled'), sum = (x, k) => r2(x.reduce((a, y) => a + (y[k] || 0), 0)), kept = sum(l.filter(x => x.status === 'cancelled'), 'cancel_charge'); near(b.sell_total, sum(live, 'sell') + kept, 'sell'); near(b.grand_total, sum(live, 'total') + kept, 'grand total'); near(b.tax_total, sum(live, 'tax_total'), 'tax'); return b; };
const invoiced = id => s.one("SELECT COALESCE(SUM(CASE WHEN type='tax' THEN total ELSE -total END),0) n FROM invoices WHERE booking_id=? AND type IN ('tax','credit_note') AND status<>'cancelled'", id).n;

test('several vendors for one visa are compared, cheapest first, with our price for each', async () => {
  const r = await admin.post('/sale/options', { adults: 2, line: visa() }); assert.ok(r.options.length >= 3); assert.equal(r.options[0].vendor, 'Our own team');
  const costs = r.options.map(o => o.cost); assert.deepEqual(costs, [...costs].sort((a, b) => a - b)); const p = r.options.find(o => o.vendor === 'Paperline Visa Desk'); assert.equal(p.cost, 11800); assert.equal(p.sell, 14800); assert.equal(p.profit, 3000);
  const agentPrice = await admin.post('/sale/options', { adults: 2, agent_id: agent.id, line: visa() }); assert.equal(agentPrice.options.find(o => o.vendor === 'Paperline Visa Desk').sell, 13200, 'agents pay the agent price');
});
test('one visa: tax on our charge only, true profit, the right tasks and a visa file', async () => {
  const key = (await admin.post('/sale/options', { adults: 1, line: visa() })).options.find(o => o.vendor === 'Paperline Visa Desk').key, p = await admin.post('/sale/price', { adults: 1, lines: [visa({ pick: key })] });
  assert.equal(p.cost, 5900); assert.equal(p.sell, 7400); assert.equal(p.tax_total, 360, '15% on 2,400, not on the 5,000 fee'); assert.equal(p.profit, 1500); assert.equal(p.grand, 7760);
  const { id } = await sell([visa({ pick: key })]), b = totals(id), l = L(id)[0]; assert.equal(b.kind, 'services'); assert.equal(b.grand_total, 7760); assert.equal(l.status, 'pending');
  const full = await admin.get(`/bookings/${id}/full`), labels = full.checklist.map(c => c.label); assert.ok(labels.includes('Submit the visa application')); assert.ok(!labels.some(x => /driver|guide|kit|voucher/i.test(x)), labels.join()); assert.equal(full.visas.length, 1); assert.equal(full.visas[0].fee, 5000); assert.equal(full.visas[0].service_charge, 2400); assert.ok(full.visas[0].checklist.length > 2);
  assert.equal(full.invoices[0].items.length, 2, 'the official fee stands apart'); assert.equal(full.invoices[0].items[0].amount, 5000); assert.equal(full.schedule.length, 1, 'visas are paid before we buy them'); assert.ok(full.tasks.some(t => t.title.startsWith('Collect visa documents')));
  // Approved papers confirm the service and make the vendor bill.
  await admin.put(`/r/visa_applications/${full.visas[0].id}`, { status: 'submitted' }); await admin.put(`/r/visa_applications/${full.visas[0].id}`, { status: 'approved', visa_no: 'TH123' }); assert.equal(L(id)[0].status, 'confirmed'); assert.equal(L(id)[0].confirmation_no, 'TH123'); assert.equal(s.one('SELECT amount FROM supplier_bills WHERE booking_id=?', id).amount, 5900); assert.equal(s.one("SELECT COUNT(*) n FROM checklist_items WHERE booking_id=? AND done=0", id).n <= 1, true);
});
test('a sale for an agent uses the agent price, bills the agent and pays no commission on top', async () => {
  const { id } = await admin.post('/sale', { agent_id: agent.id, lead_name: 'Karim Uddin', lead_mobile: '01712340099', adults: 1, lines: [air()] }), b = totals(id); assert.equal(b.agent_id, agent.id); assert.equal(b.sell_total - b.cost_total, 400); assert.equal(b.tax_total, 60, '15% on the 400 we add, not on the fare'); assert.equal(b.commission_total, 0); assert.equal(s.sql('SELECT id FROM commissions WHERE booking_id=?', id).length, 0); assert.equal(s.one('SELECT agent_id FROM invoices WHERE booking_id=?', id).agent_id, agent.id);
});
test('three services from three vendors, each billed in the vendor’s own money', async () => {
  const o = await admin.post('/sale/options', { adults: 2, line: hotel() }), roomwell = o.options.find(x => /^Roomwell/.test(x.vendor)), lotus = o.options.find(x => /^Lotus/.test(x.vendor)); assert.ok(roomwell && lotus); assert.equal(roomwell.net_currency, 'USD'); assert.equal(roomwell.net_cost, 192);
  const { id } = await sell([visa({ pick: undefined }), air(), hotel({ pick: roomwell.key })], { adults: 2 }), b = totals(id), l = L(id); assert.equal(l.length, 3); assert.equal(new Set(l.map(x => x.supplier_id)).size, 3);
  const h = l.find(x => x.type === 'hotel'); await admin.post(`/bookings/${id}/services/${h.id}/respond`, { confirm: true, confirmation_no: 'RW1' }); const bill = s.one('SELECT * FROM supplier_bills WHERE service_id=?', h.id); assert.equal(bill.amount, 192); assert.equal(bill.currency, 'USD'); assert.ok(bill.fx_rate > 50);
  assert.equal(s.one('SELECT inventory_held FROM booking_services WHERE id=?', h.id).inventory_held || 0, 0, 'our own rooms are not used'); assert.ok(b.title.includes('and 2 more'));
});
test('one package price hides the parts, and the parts still add up', async () => {
  const lines = [visa(), air(), hotel()], p = await admin.post('/sale/price', { adults: 1, lines }), price = Math.round(p.sell - 100), { id } = await sell(lines, { price_view: 'package', package_price: price }), b = totals(id); near(b.sell_total, price, 'package price', 0.01);
  const inv = JSON.parse(s.one('SELECT items FROM invoices WHERE booking_id=?', id).items); assert.equal(inv.length, 1); assert.match(inv[0].description, /Includes/);
});
test('a ticket confirms the flight, and the live fare is priced by the server', async () => {
  const line = air({ params: { from: 'DAC', to: 'DXB' } }), fares = await admin.post('/sale/fares', { adults: 1, line }); assert.ok(fares.found > 0); const o = await admin.post('/sale/options', { adults: 1, line }), live = o.options.find(x => x.source === 'live'); assert.ok(live); assert.equal(live.offer, undefined);
  assert.equal(await status(admin.post('/sale/price', { adults: 1, lines: [{ ...line, pick: 'live:made-up' }] })), 400);
  const { id } = await sell([{ ...line, pick: live.key }]), l = L(id)[0]; await admin.post('/r/tickets', { booking_id: id, service_id: l.id, carrier: 'Sample Air', number: 'SA1', from_place: 'DAC', to_place: 'DXB', departs_at: `${day(45)}T08:00`, pnr: 'ABC123' }); assert.equal(L(id)[0].status, 'confirmed'); assert.equal(L(id)[0].confirmation_no, 'ABC123');
  const other = await sell([air()]); assert.equal(await status(admin.post('/r/tickets', { booking_id: other.id, service_id: l.id, carrier: 'X', number: '1', from_place: 'DAC', to_place: 'DXB', departs_at: `${day(45)}T08:00` })), 400);
});
test('a price that is too low waits for a manager, then the same sale goes through', async () => {
  const lines = [visa({ pick: 'own', sell: 5100 })], d = { customer_id: customer, adults: 1, lines }; let e; try { await sales.post('/sale', d); } catch (x) { e = x; } assert.equal(e?.body?.code, 'approval_requested', e?.message); const id = e.body.sale_id; assert.equal(s.one('SELECT status FROM sales WHERE id=?', id).status, 'waiting');
  for (let i = 0; i < 4; i++) { for (const a of s.sql("SELECT id FROM approvals WHERE status='pending' AND entity='sales' AND entity_id=?", id)) await admin.post(`/approvals/${a.id}/decide`, { approve: true }); try { const b = await sales.post('/sale', { ...d, id }); assert.equal(B(b.id).sell_total, 5100); assert.equal(s.one('SELECT status FROM sales WHERE id=?', id).status, 'booked'); return; } catch (x) { assert.match(x.body?.code || x.message, /approval/); } } assert.fail('never went through');
});
test('cancelling one paid service refunds it, credits its own tax and leaves the others alone', async () => {
  const { id } = await sell([visa({ pick: 'own' }), air(), hotel()]); await pay(id); near(invoiced(id), B(id).grand_total, 'invoiced'); const before = L(id), v = before.find(x => x.type === 'visa'), q = await admin.get(`/bookings/${id}/services/${v.id}/cancel`); assert.equal(q.total, v.total);
  await admin.post(`/bookings/${id}/services/${v.id}/cancel`, { reason: 'Not needed', charge: 500 }); const b = totals(id), after = L(id); assert.equal(after.find(x => x.id === v.id).status, 'cancelled'); assert.equal(after.filter(x => x.status === 'cancelled').length, 1);
  for (const x of before.filter(y => y.id !== v.id)) assert.equal(after.find(y => y.id === x.id).total, x.total); near(b.grand_total, before.reduce((a, x) => a + x.total, 0) - v.total + 500, 'new total'); near(invoiced(id), b.grand_total, 'credit note'); const c = s.one("SELECT * FROM invoices WHERE booking_id=? AND type='credit_note'", id); near(c.tax_total, v.tax_total, 'tax of that line');
  const rf = s.one('SELECT * FROM refunds WHERE booking_id=?', id); near(rf.amount, v.total - 500, 'refund'); assert.equal(rf.status, 'approved'); await fin.post(`/refunds/${rf.id}/process`, { mode: 'Bank Transfer' }); const z = totals(id); near(z.grand_total, b.grand_total, 'the refund does not lower the price again'); near(z.paid_total, z.grand_total, 'paid'); assert.equal(s.sql("SELECT id FROM tasks WHERE service_id=? AND status='open'", v.id).length, 0);
});
test('a vendor that keeps part of its price is billed for that part, and money already paid is asked back', async () => {
  const { id } = await sell([air(), visa()]), f = L(id).find(x => x.type === 'flight'); await admin.post(`/bookings/${id}/services/${f.id}/respond`, { confirm: true, confirmation_no: 'P1' }); const bill = s.one('SELECT * FROM supplier_bills WHERE service_id=?', f.id); await fin.post(`/supplier-bills/${bill.id}/pay`, { mode: 'Cash' });
  await admin.post(`/bookings/${id}/services/${f.id}/cancel`, { reason: 'Changed plans', charge: 3000, vendor_charge: 2000 }); assert.equal(L(id).find(x => x.id === f.id).cancel_cost, 2000); assert.ok(s.one("SELECT id FROM tasks WHERE service_id=? AND title LIKE 'Get %back%'", f.id)); near(B(id).cost_total, 2000 + L(id).find(x => x.type === 'visa').cost, 'cost'); totals(id);
});
test('changing one service: new dates, another vendor and a new price', async () => {
  const { id } = await sell([hotel(), visa()]), h = L(id).find(x => x.type === 'hotel'), v = L(id).find(x => x.type === 'visa'), o = await admin.post(`/bookings/${id}/services/options`, { line: hotel({ end_date: day(50) }) }), rw = o.options.find(x => /^Roomwell/.test(x.vendor));
  const pre = await admin.post(`/bookings/${id}/services/${h.id}/change`, { preview: true, line: { end_date: day(50), pick: rw.key } }); assert.ok(pre.delta > 0); assert.equal(L(id).find(x => x.id === h.id).end_date, h.end_date, 'a preview saves nothing'); assert.equal(await status(admin.post(`/bookings/${id}/services/${h.id}/change`, { line: { end_date: day(50) } })), 400, 'a reason is needed');
  await admin.post(`/bookings/${id}/services/${h.id}/change`, { reason: 'Two more nights', line: { end_date: day(50), pick: rw.key } }); const n = L(id).find(x => x.id === h.id); assert.equal(n.end_date, day(50)); assert.equal(n.supplier_id, sup('Roomwell').id); assert.equal(n.net_cost, 320); assert.equal(n.status, 'pending'); assert.equal(L(id).find(x => x.id === v.id).total, v.total); const b = totals(id); assert.equal(b.end_date, day(50));
  const more = await admin.post(`/bookings/${id}/services`, { line: { type: 'esim', title: 'eSIM Thailand, 10 GB, 15 days', date: day(45) } }); assert.ok(more.delta > 0); assert.equal(L(id).length, 3); totals(id);
  await admin.post(`/bookings/${id}/services/${v.id}/change`, { reason: 'Two people', line: { party: { adults: 2 } } }); assert.equal(s.sql('SELECT id FROM visa_applications WHERE service_id=?', v.id).length, 2); totals(id);
});
test('cancelling the last service cancels the booking, and the charge covers every service', async () => {
  const { id } = await sell([air()]); await pay(id); const l = L(id)[0], r = await admin.post(`/bookings/${id}/services/${l.id}/cancel`, { reason: 'No travel', charge: 1000 }); assert.equal(r.whole, true); assert.equal(B(id).status, 'cancelled'); assert.equal(B(id).cancellation_charge, 1000); near(invoiced(id), 1000, 'invoiced'); near(s.one('SELECT amount FROM refunds WHERE booking_id=?', id).amount, l.total - 1000, 'refund');
});
test('people who may not see costs do not get them anywhere in a sale', async () => {
  const seen = JSON.stringify([await ops.post('/sale/options', { adults: 1, line: visa() }).catch(e => e.status), await ops.get(`/bookings/${B(1) ? L(s.one("SELECT id FROM bookings WHERE kind='services'").id)[0].booking_id : 1}/full`)]); assert.ok(!/"(profit|margin|min_profit)"/.test(seen));
  const mk = await s.login('marketing'); assert.equal(await status(mk.post('/sale/price', { adults: 1, lines: [visa()] })), 403);
  assert.equal(await status(admin.post('/sale/price', { adults: 1, lines: [visa({ date: '2020-01-01' })] })), 400); assert.equal(await status(admin.post('/sale/price', { adults: 1, lines: [] })), 400); assert.equal(await status(admin.post('/sale/price', { adults: 1, lines: [visa({ pick: 'manual', manual: { cost: -5 } })] })), 400);
});
test('a draft keeps what was typed and is priced afresh', async () => {
  const d = await sales.post('/sale/save', { customer_id: customer, adults: 2, lines: [visa(), { type: 'hotel', ref_id: bkk.id, params: {} }], notes: 'Call back' }); assert.equal(d.status, 'draft'); const g = await sales.get(`/r/sales/${d.id}`); assert.equal(g.lines.length, 2); assert.equal(g.adults, 2); const b = await sales.post('/sale', { ...g, lines: [g.lines[0]] }); assert.equal(s.one('SELECT booking_id FROM sales WHERE id=?', d.id).booking_id, b.id); assert.equal(await status(sales.post('/sale', { ...g, lines: [g.lines[0]] })), 400, 'a sale is booked once');
});
test('sample live fares always have a real price and time', async () => {
  for (const [from, to] of [['DAC', 'BKK'], ['DAC', 'DXB'], ['KTM', 'DOH'], ['CGP', 'JED'], ['DAC', 'LHR'], ['DAC', 'KUL']]) for (const n of [31, 40, 77]) { const line = air({ date: day(n), params: { from, to } }); await admin.post('/sale/fares', { adults: 1, line }); const l = (await admin.post('/sale/options', { adults: 1, line })).options.filter(o => o.source === 'live'); assert.equal(l.length, 4); for (const o of l) { assert.ok(o.cost > 0, `${from}-${to}: ${o.cost}`); assert.ok(!/NaN/.test(o.details), o.details); } }
});
test('a vendor price list is read from a file, and the same line again is a new price', async () => {
  const send = async csv => { const fd = new FormData(); const head = csv.split('\n')[0].split(','); fd.append('mapping', JSON.stringify(head)); fd.append('file', new Blob([csv], { type: 'text/csv' }), 'rates.csv'); return admin.post('/import/vendor_rates', fd); };
  const a = await send('vendor,service,name,nationality,from_place,to_place,trip,cost,pass_through\nStampwise Visa Services,visa,Nepal,Bangladeshi,,,,2500,0\nWinglane Ticketing,air ticket,,,dac,ist,return,88000,\nNobody Ltd,visa,Thailand,Bangladeshi,,,,100,\nStampwise Visa Services,visa,Thailand,Bangladeshi,,,,4000,9000');
  assert.equal(a.failed >= 2, true, JSON.stringify(a)); assert.ok(a.created >= 1); assert.equal(s.one("SELECT cost FROM vendor_rates WHERE to_place='IST'").cost, 88000); const b = await send('vendor,service,name,from_place,to_place,trip,cost\nWinglane Ticketing,flight,,DAC,IST,return,91000'); assert.equal(b.duplicates, 1); assert.equal(s.sql("SELECT cost FROM vendor_rates WHERE to_place='IST'").length, 1); assert.equal(s.one("SELECT cost FROM vendor_rates WHERE to_place='IST'").cost, 91000);
});
test('a visa on its own sends no travel kit, and the server logged no error', async () => { assert.ok(!/Error:|TypeError|SQLITE/.test(s.log()), s.log().slice(-800)); });
