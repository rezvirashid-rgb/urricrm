// Sends text smaller. Live event streams and files are written in pieces, so they are left as they are.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const TEXT = /^(text\/(?!event-stream)|application\/(json|javascript|manifest\+json|xml)|image\/svg)/i;
const pick = req => { const a = String(req.headers['accept-encoding'] || ''); return /\bbr\b/.test(a) ? 'br' : /\bgzip\b/.test(a) ? 'gzip' : ''; };
const pack = (enc, buf, best) => (enc === 'br' ? zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: best ? 11 : 4 } }) : zlib.gzipSync(buf, { level: best ? 9 : 5 }));

export function compress(req, res, next) {
  const send = res.send;
  res.send = function (body) {
    const enc = pick(req);
    if (enc && (typeof body === 'string' || Buffer.isBuffer(body)) && body.length > 1024 && !res.getHeader('Content-Encoding') && !res.getHeader('Content-Disposition')) {
      if (!res.getHeader('Content-Type') && typeof body === 'string') res.type('html');
      const type = String(res.getHeader('Content-Type') || '');
      if (TEXT.test(type)) {
        if (typeof body === 'string' && !/charset=/i.test(type)) res.setHeader('Content-Type', `${type}; charset=utf-8`);
        res.vary('Accept-Encoding'); res.setHeader('Content-Encoding', enc);
        return send.call(this, pack(enc, Buffer.from(body)));
      }
    }
    return send.call(this, body);
  };
  next();
}

// The built app: each file is packed once, on first use, and kept. The names change with the content.
export function builtAssets(dir) {
  const kept = new Map(), types = { '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
  return (req, res, next) => {
    const enc = pick(req), name = req.path.slice(1), type = types[path.extname(name)];
    if (!enc || !type || !/^[\w.-]+$/.test(name) || !['GET', 'HEAD'].includes(req.method)) return next();
    let buf = kept.get(enc + name);
    if (!buf) { try { buf = pack(enc, fs.readFileSync(path.join(dir, name)), true); } catch { return next(); } kept.set(enc + name, buf); }
    res.writeHead(200, { 'Content-Type': type, 'Content-Encoding': enc, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable', Vary: 'Accept-Encoding' });
    res.end(req.method === 'HEAD' ? undefined : buf);
  };
}
