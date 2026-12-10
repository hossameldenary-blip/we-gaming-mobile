const CACHE_NAME = 'we-gaming-mobile-shell-v8'
const SCOPE_URL = self.registration.scope
const INDEX_URL = new URL('index.html', SCOPE_URL).href
const APP_SHELL = [SCOPE_URL, INDEX_URL, new URL('manifest.webmanifest', SCOPE_URL).href, new URL('logo.svg', SCOPE_URL).href]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // reload عشان قشرة التطبيق تتحفظ من الشبكة مش من كاش المتصفح.
      .then((cache) => cache.addAll(APP_SHELL.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith('we-gaming-mobile-') && key !== CACHE_NAME)
        .map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return

  if (request.mode === 'navigate') {
    // نتخطى كاش المتصفح عشان الريفريش يجيب آخر index.html بدل نسخة قديمة.
    event.respondWith(
      fetch(request, { cache: 'no-store' })
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            void caches.open(CACHE_NAME).then((cache) => cache.put(INDEX_URL, copy))
          }
          return response
        })
        .catch(async () => (await caches.match(INDEX_URL)) || (await caches.match(SCOPE_URL))),
    )
    return
  }

  event.respondWith(
    caches.match(request).then((cached) => fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone()
          void caches.open(CACHE_NAME).then((cache) => cache.put(request, copy))
        }
        return response
      })
      .catch(() => cached || Response.error())),
  )
})
