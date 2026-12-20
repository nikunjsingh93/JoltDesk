// Service worker of JoltDesk Web. It only shows a page when the server cannot be reached.
// Nothing else is stored: pages behind the login must not stay readable on the device.
const CACHE='joltdesk-offline-1',PAGE='/offline.html';
self.addEventListener('install',event=>event.waitUntil(caches.open(CACHE).then(cache=>cache.add(new Request(PAGE,{cache:'reload'}))).then(()=>self.skipWaiting())));
self.addEventListener('activate',event=>event.waitUntil(caches.keys().then(names=>Promise.all(names.filter(name=>name!==CACHE).map(name=>caches.delete(name)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',event=>{
  // Downloads and previews stay with the browser.
  if(event.request.mode!=='navigate'||new URL(event.request.url).pathname.startsWith('/hosted/'))return;
  event.respondWith(fetch(event.request).catch(()=>caches.match(PAGE)));
});
