import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { boot, status } from './helper.js';

const s = await boot();
let admin, support, manager, book, accounts, supportId;
const raw = ({ from = 'Rina Rahman <rina@example.com>', to = 'bookings@agency.example', cc, subject = 'Question about Bhutan', id, inReplyTo, body = 'Hello, is the October tour open?', headers = [], file, html }) => {
  const h = [`From: ${from}`, `To: ${to}`, cc && `Cc: ${cc}`, `Subject: ${subject}`, id && `Message-ID: ${id}`, inReplyTo && `In-Reply-To: ${inReplyTo}`, inReplyTo && `References: ${inReplyTo}`, ...headers, 'MIME-Version: 1.0'].filter(Boolean);
  if (html) return [...h, 'Content-Type: text/html; charset=utf-8', '', html].join('\r\n');
  if (!file) return [...h, 'Content-Type: text/plain; charset=utf-8', '', body].join('\r\n');
  return [...h, 'Content-Type: multipart/mixed; boundary=b1', '', '--b1', 'Content-Type: text/plain', '', body, '--b1', `Content-Type: application/pdf; name="${file}"`, `Content-Disposition: attachment; filename="${file}"`, 'Content-Transfer-Encoding: base64', '', Buffer.from('%PDF-1.4 test').toString('base64'), '--b1--', ''].join('\r\n');
};
const arrive = async (box, mail, who = admin) => (await who.post('/sandbox/mail', { account_id: box, raw: raw(mail) }));
const codeOf = (who, p) => who.get(p).then(() => 200, e => e.status);
const thread = async (id, who = admin) => who.get(`/inbox/${id}`);
const settings = (name, address, more = {}) => ({ name, address, smtp_host: 'mail.agency.example', imap_host: 'mail.agency.example', ...more });

before(async () => {
  [admin, support, manager] = [await s.login('admin'), await s.login('support'), await s.login('manager')];
  supportId = s.one("SELECT id FROM users WHERE email LIKE 'support@%'").id;
  book = await admin.post('/mail/accounts', settings('Bookings', 'bookings@agency.example', { signature: 'Bookings desk\nOpen every day', enquiries: true }));
  accounts = await admin.post('/mail/accounts', settings('Accounts', 'accounts@agency.example', { members: [supportId] }));
});

test('mailboxes are added by the Super Admin and never give the password back', async () => {
  const saved = await admin.post('/mail/accounts', settings('Visa', 'visa@agency.example', { password: 'very-secret-1' }));
  assert.equal(saved.has_password, true);
  const list = await admin.get('/mail/accounts');
  assert.ok(!JSON.stringify(list).includes('very-secret'));
  assert.ok(!s.one('SELECT password FROM mail_accounts WHERE account_id=?', saved.id).password.includes('very-secret'));
  await status(403, () => support.get('/mail/accounts'));
  await status(403, () => manager.post('/mail/accounts', settings('X', 'x@agency.example')));
  await status(400, () => admin.post('/mail/accounts', settings('Again', 'bookings@agency.example')));
  await status(400, () => admin.put(`/r/channel_accounts/${saved.id}`, { identifier: 'other@agency.example' }));
  await admin.del(`/mail/accounts/${saved.id}`);
  assert.equal((await admin.get('/mail/accounts')).find(x => x.id === saved.id).has_password, false);
});

test('a new writer opens an enquiry, and the reply goes from the same mailbox in the same thread with CC and signature', async () => {
  const m = await arrive(book.id, { id: '<first@example.com>', cc: 'Karim <karim@example.com>, bookings@agency.example', file: 'passport.pdf' });
  const d = await thread(m.conversation_id);
  assert.equal(d.conversation.account_id, book.id);
  assert.ok(d.conversation.query_id);
  assert.equal(d.reply.to, 'rina@example.com');
  assert.equal(d.reply.cc, 'karim@example.com');
  assert.equal(d.messages[0].media[0].name, 'passport.pdf');
  assert.equal(await codeOf(admin, `/documents/${d.messages[0].media[0].id}/file`), 200);
  const sent = await support.post('/messages', { conversation_id: m.conversation_id, subject: 'Re: Question about Bhutan', body: 'Yes, it is open.', to: d.reply.to, cc: d.reply.cc });
  const row = s.one('SELECT * FROM messages WHERE id=?', sent.id);
  assert.equal(row.in_reply_to, '<first@example.com>');
  assert.match(row.refs, /<first@example\.com>/);
  assert.match(row.message_id, /@agency\.example>$/);
  assert.equal(row.cc, 'karim@example.com');
  assert.match(row.body, /Bookings desk/);
  // Their colleague answers our reply: it stays in the conversation.
  const back = await arrive(book.id, { from: 'karim@example.com', id: '<second@example.com>', inReplyTo: row.message_id, body: 'Thank you' });
  assert.equal(back.conversation_id, m.conversation_id);
  assert.equal((await thread(m.conversation_id)).reply.to, 'karim@example.com');
  await status(400, () => support.post('/messages', { conversation_id: m.conversation_id, subject: 'x', body: 'y', cc: 'a@b.co\r\nBcc: other@example.com' }));
});

test('the same person writing to another mailbox gets a separate conversation, and a repeat is ignored', async () => {
  const a = await arrive(book.id, { from: 'two@example.com', id: '<t1@example.com>' });
  const enquiries = s.one('SELECT COUNT(*) n FROM queries').n;
  const b = await arrive(accounts.id, { from: 'two@example.com', id: '<t1@example.com>', to: 'accounts@agency.example' });
  assert.notEqual(a.conversation_id, b.conversation_id);
  assert.equal((await arrive(book.id, { from: 'two@example.com', id: '<t1@example.com>' })).id, null);
  assert.equal(s.one('SELECT COUNT(*) n FROM queries').n, enquiries, 'a private mailbox opens no enquiry');
});

test('a mailbox for named people is closed to everyone else, everywhere its mail could show', async () => {
  const m = await arrive(accounts.id, { from: 'vendor@example.com', to: 'accounts@agency.example', id: '<secret@example.com>', subject: 'Zebrafinch invoice', body: 'Zebrafinch bank details follow', file: 'zebra.pdf' });
  const mine = await thread(m.conversation_id, support);
  const file = mine.messages[0].media[0].id;
  assert.equal(await codeOf(support, `/documents/${file}/file`), 200);
  await status(404, () => manager.get(`/inbox/${m.conversation_id}`));
  await status(404, () => manager.post('/messages', { conversation_id: m.conversation_id, subject: 'x', body: 'y' }));
  for (const path of ['/r/conversations?limit=200', '/r/conversations?q=Zebrafinch', '/r/messages?limit=200', '/r/messages?q=Zebrafinch', '/r/documents?limit=200', '/r/activities?limit=200', '/notifications']) {
    const seen = await manager.get(path).catch(e => e.body);
    assert.ok(!String(Buffer.isBuffer(seen) ? seen : JSON.stringify(seen)).toLowerCase().includes('zebra'), path);
  }
  assert.equal(await codeOf(manager, `/documents/${file}/file`), 403);
  await status(404, () => manager.get(`/support/thread/${m.conversation_id}`));
  assert.ok(!(await manager.get('/mail/boxes')).some(b => b.id === accounts.id));
  await status(403, () => manager.post('/inbox/start', { channel: 'email', address: 'vendor@example.com', account_id: accounts.id }));
  await status(400, () => admin.put(`/r/conversations/${m.conversation_id}`, { assigned_to: s.one("SELECT id FROM users WHERE email LIKE 'manager@%'").id }));
  await admin.put(`/r/conversations/${m.conversation_id}`, { account_id: null }).catch(() => {});
  assert.equal(s.one('SELECT account_id FROM conversations WHERE id=?', m.conversation_id).account_id, accounts.id, 'mail cannot be moved out of its mailbox');
});

test('automatic replies and mailing lists are kept quietly', async () => {
  for (const [i, extra] of [{ headers: ['Auto-Submitted: auto-replied'] }, { headers: ['Precedence: bulk'] }, { subject: 'Out of office: back Monday' }].entries()) {
    const m = await arrive(book.id, { from: `auto${i}@example.com`, id: `<auto${i}@example.com>`, ...extra });
    const c = s.one('SELECT * FROM conversations WHERE id=?', m.conversation_id);
    assert.equal(c.query_id, null);
    assert.equal(c.waiting_since, null);
    assert.ok(!c.unread);
    assert.equal(s.one("SELECT COUNT(*) n FROM messages WHERE conversation_id=? AND direction='out'", c.id).n, 0);
  }
});

test('a bounce marks the message that did not arrive', async () => {
  const m = await arrive(book.id, { from: 'gone@example.com', id: '<gone@example.com>' });
  const sent = await support.post('/messages', { conversation_id: m.conversation_id, subject: 'Re: hello', body: 'Answer' });
  const id = s.one('SELECT message_id FROM messages WHERE id=?', sent.id).message_id;
  const enquiries = () => s.one('SELECT COUNT(*) n FROM queries').n, before = enquiries();
  await arrive(book.id, { from: 'Mail Delivery System <MAILER-DAEMON@mail.example.com>', id: '<bounce@mail.example.com>', subject: 'Undelivered Mail Returned to Sender', body: `This address was not found.\nMessage-ID: ${id}` });
  assert.equal(s.one('SELECT status FROM messages WHERE id=?', sent.id).status, 'failed');
  assert.equal(enquiries(), before);
});

test('the original layout is kept for the locked view, and plain text is what people read', async () => {
  const m = await arrive(book.id, { from: 'html@example.com', id: '<h@example.com>', html: '<p>Fare <b>list</b></p><script>alert(1)</script><img src="https://tracker.example/x.gif">' });
  const [msg] = (await thread(m.conversation_id)).messages;
  assert.match(msg.body, /Fare/);
  assert.ok(!msg.body.includes('<script'));
  assert.match(msg.html, /<b>list<\/b>/);
});

test('an email that has a file and only a formatted body still shows its words', async () => {
  const mail = ['From: rich@example.com', 'Subject: Rich', 'Message-ID: <rich@example.com>', 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b', '', '--b', 'Content-Type: text/html', '', '<h3>Four seats</h3><p>for Bhutan</p>', '--b', 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename="a.pdf"', '', '%PDF', '--b--', ''].join('\r\n');
  const m = await admin.post('/sandbox/mail', { account_id: book.id, raw: mail });
  assert.match((await thread(m.conversation_id)).messages[0].body, /Four seats\s+for Bhutan/);
});

test('mail from our own mailboxes is not taken in as a customer', async () => {
  assert.equal((await arrive(book.id, { from: 'accounts@agency.example', id: '<own@agency.example>' })).id, null);
});
