// Every address the server answers, read from the running routers, so that a new route cannot escape the rights test.
export async function allRoutes(s) {
  const express = (await import('express')).default, use = express.Router.prototype.use;
  express.Router.prototype.use = function (...a) { const n = this.stack.length, r = use.apply(this, a); if (typeof a[0] === 'string') for (const l of this.stack.slice(n)) l.at = a[0]; return r; };
  const load = f => s.module(f), out = [];
  const walk = (router, prefix, area) => {
    for (const l of router.stack) {
      if (l.route) for (const method of Object.keys(l.route.methods)) for (const p of [l.route.path].flat()) out.push({ area, method: method.toUpperCase(), path: (prefix + p).replace(/\/$/, '') });
      else if (l.handle?.stack) walk(l.handle, prefix + (l.at || ''), area);
    }
  };
  const staff = ['admin', 'sales', 'bookings', 'sale', 'money', 'desk', 'vendors', 'journey', 'live', 'growth', 'after', 'packs', 'comms', 'support', 'plan'];
  const auth = await load('routes/auth.js');
  walk(auth.open, '/api/auth', 'open');
  walk(auth.authed, '/api', 'staff');
  for (const f of staff) walk((await load(`routes/${f}.js`)).r, '/api', 'staff');
  walk((await load('crud.js')).crud, '/api/r', 'records');
  walk((await load('routes/portals.js')).portals, '/api/portal', 'portal');
  walk((await load('partner.js')).partner, '/api/v1', 'partner');
  await load('schema.js'); const { meta } = await load('db.js');
  return { routes: out, entities: Object.keys(meta) };
}
