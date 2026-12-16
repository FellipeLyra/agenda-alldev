const version = 'agenda-shell-26';
const assets = ['/','/index.html','/style.css','/app.js','/calendar-core.js','/icons.js','/logo-branca.png','/app-icon.svg','/manifest.webmanifest'];
self.addEventListener('install', event => event.waitUntil(caches.open(version).then(cache => cache.addAll(assets)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('agenda-shell-') && key !== version).map(key => caches.delete(key)))).then(() => self.clients.claim())));
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url=new URL(self.registration.scope);
  const id=event.notification.data?.taskRequest;
  if (typeof id==='string'&&/^[0-9a-f-]{36}$/i.test(id)) url.hash='tarefa='+id;
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const client=windows.find(item=>new URL(item.url).pathname===url.pathname);
    if (client) {
      if (!url.hash) return client.focus();
      const opened=await client.navigate(url.href).catch(()=>null);
      if (opened) return opened.focus();
    }
    return self.clients.openWindow(url.href);
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin || !assets.includes(url.pathname)) return;
  event.respondWith(fetch(event.request).then(response => {
    if (response.ok) {
      const copy = response.clone();
      event.waitUntil(caches.open(version).then(cache => cache.put(url.pathname, copy)));
    }
    return response;
  }).catch(() => caches.match(url.pathname)));
});
