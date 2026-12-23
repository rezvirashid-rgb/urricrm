// Calls to addresses that a customer typed in (SMS gateways, mail servers, pictures).
// When many agencies share a server, such an address must never lead into the server's own network.
import dns from 'node:dns/promises';
import net from 'node:net';
import { SAAS } from './config.js';

const inside = new net.BlockList();
for (const [a, b] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 3]]) inside.addSubnet(a, b);
for (const [a, b] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]]) inside.addSubnet(a, b, 'ipv6');
const isInside = ip => { const v4 = /^::ffff:([\d.]+)$/i.exec(ip)?.[1]; return v4 ? inside.check(v4) : inside.check(ip, net.isIPv6(ip) ? 'ipv6' : 'ipv4'); };
export async function outside(host) {
  if (!SAAS) return;
  const h = String(host || '').replace(/^\[|\]$/g, ''), list = net.isIP(h) ? [{ address: h }] : await dns.lookup(h, { all: true }).catch(() => { throw new Error(`${h} could not be found`); });
  if (list.some(x => isInside(x.address))) throw new Error(`${h} is not a public address`);
}
export async function safeFetch(url, opt = {}) {
  if (!SAAS) return fetch(url, opt);
  for (let i = 0; i < 4; i++) {
    const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw new Error('Only web addresses can be used'); await outside(u.hostname);
    const r = await fetch(u, { ...opt, redirect: 'manual' }), to = [301, 302, 303, 307, 308].includes(r.status) && r.headers.get('location'); if (!to) return r;
    const next = new URL(to, u); if (next.origin !== u.origin) opt = { ...opt, headers: Object.fromEntries(Object.entries(opt.headers || {}).filter(([k]) => !/^(authorization|cookie)$/i.test(k))) };
    if (r.status === 303 || ([301, 302].includes(r.status) && opt.method === 'POST')) opt = { ...opt, method: 'GET', body: undefined }; url = next.href;
  }
  throw new Error('Too many redirects');
}
