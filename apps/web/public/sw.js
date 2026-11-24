// maocode's service worker: the app shell starts offline; nothing secret is ever cached.
//
// 1. Navigations are network-first. The copy kept for offline start has the `maocode-token` meta tag removed (the dev
//    server injects the transport token into the page) and an offline notice inside #app, which the app replaces as
//    soon as it boots.
// 2. Content-hashed build assets (/assets/*), the icons and the manifest are cache-first: they never change in place.
// 3. Everything else (the kernel's WebSocket, Vite's dev modules, any request with credentials) goes straight to the
//    network and is never stored.
const version = 'maocode-shell-v1'
const shellUrl = '/'
const staticAssets = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/icon-maskable-512.png', '/icons/icon.svg']

const offlineNotice =
  '<div data-offline-shell style="font:15px/1.6 system-ui,sans-serif;max-width:28rem;margin:20vh auto;padding:0 24px;color:#48484f">' +
  '<p style="margin:0 0 8px;font-weight:600;color:inherit">maocode is offline</p>' +
  '<p style="margin:0">Your threads are on the machine running maocode. This page reconnects when the network is back.</p></div>'

/** The page without its secret: the token meta tag goes, the offline notice fills the empty app container. */
const sanitize = html =>
  html.replace(/<meta[^>]*name=["']maocode-token["'][^>]*>/gi, '').replace(/<div id="app"><\/div>/, `<div id="app">${offlineNotice}</div>`)

const cacheShell = async response => {
  const html = sanitize(await response.clone().text())
  const cache = await caches.open(version)
  await cache.put(shellUrl, new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Maocode-Shell': 'sanitized' } }))
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(version)
      .then(cache => cache.addAll(staticAssets))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(key => key !== version).map(key => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

const cacheable = url => url.pathname.startsWith('/assets/') || staticAssets.includes(url.pathname)

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || request.headers.has('Authorization')) return
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          if (response.ok && url.pathname === shellUrl) event.waitUntil(cacheShell(response))
          return response
        })
        .catch(() =>
          caches
            .open(version)
            .then(cache => cache.match(shellUrl))
            .then(cached => cached ?? Response.error()),
        ),
    )
    return
  }
  if (!cacheable(url)) return
  event.respondWith(
    caches.open(version).then(cache =>
      cache.match(request).then(
        cached =>
          cached ??
          fetch(request).then(response => {
            if (response.ok) event.waitUntil(cache.put(request, response.clone()))
            return response
          }),
      ),
    ),
  )
})
