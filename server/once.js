// A save that is sent twice (a lost reply on a weak network, a second tap) is done once.
// The screen sends the same one-time key again; the first answer is returned and nothing new is written.
import { AsyncResource } from 'node:async_hooks';
import { insert, row, run } from './db.js';
import { HttpError } from './core.js';
import { sha256 } from './crypto.js';

export function once(req, res, next) {
  const key = req.method === 'POST' && req.get('x-once'); if (!key || !req.session?.id) return next();
  const scope = sha256(`${req.session.id} ${req.originalUrl} ${String(key).slice(0, 80)}`);
  const was = row('once_keys', 'WHERE scope=?', scope);
  if (was?.status) return res.status(was.status).type('application/json').send(was.body);
  // still being worked on; after two minutes the first try is taken to be lost
  if (was && was.created_at > new Date(Date.now() - 120000).toISOString()) throw new HttpError(409, 'This is already being saved. Wait a moment, then look before you try again.');
  if (was) run('DELETE FROM once_keys WHERE id=?', was.id);
  const id = insert('once_keys', { scope, status: 0 }).id;
  let done = false; const json = res.json.bind(res);
  // only a finished save is remembered: after a refusal the person corrects and saves again
  const forget = () => run('DELETE FROM once_keys WHERE id=?', id);
  res.json = body => {
    done = true; const text = JSON.stringify(body);
    if (res.statusCode < 300 && text !== undefined && text.length < 200000) run('UPDATE once_keys SET status=?, body=? WHERE id=?', res.statusCode, text, id); else forget();
    return json(body);
  };
  res.on('close', AsyncResource.bind(() => { if (!done) try { forget(); } catch { /* the database was closed */ } }));
  next();
}
