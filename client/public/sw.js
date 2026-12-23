// Keeps the app shell available and shows push notifications. API data is never cached.
const SHELL = 'urri-shell-v1';
self.addEventListener('install', e => { e.waitUntil(caches.open(SHELL).then(c => c.addAll(['/icon.svg', '/manifest.webmanifest'])).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== SHELL).map(x => caches.delete(x)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  if (u.pathname.startsWith('/assets/')) e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(x => x.put(e.request, c)); } return r; })));
  else if (e.request.mode === 'navigate' && !/^\/(site|i|pay|kit|f|l|t|api|media|calendar)(\/|$)/.test(u.pathname)) e.respondWith(fetch(e.request).then(r => { if (r.ok) { const c = r.clone(); caches.open(SHELL).then(x => x.put('/', c)); } return r; }).catch(() => caches.match('/').then(r => r || new Response('You are offline. Connect to the network and reload.', { headers: { 'Content-Type': 'text/plain' } }))));
});
self.addEventListener('push', e => { let d = {}; try { d = e.data.json(); } catch { d = { title: 'New message', body: e.data?.text() }; } e.waitUntil(self.registration.showNotification(d.title || 'Urri CRM', { body: d.body || '', icon: '/icon-192.png', badge: '/icon-192.png', data: { link: d.link || '/' } })); });
self.addEventListener('notificationclick', e => { e.notification.close(); const link = e.notification.data?.link || '/'; e.waitUntil(self.clients.matchAll({ type: 'window' }).then(l => { const w = l[0]; if (w) { w.navigate(link); return w.focus(); } return self.clients.openWindow(link); })); });
