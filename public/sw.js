const PASSTHROUGH_PREFIXES = ['/api/', '/_server-islands/'];

function isSpecialRequest(request) {
  if (request.method !== 'GET') return true;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return true;
  if (request.headers.has('range')) return true;
  return Boolean(request.headers.get('accept')?.includes('text/event-stream'));
}

function shouldIntercept(request) {
  if (isSpecialRequest(request)) return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  return !PASSTHROUGH_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', (event) => {
  if (!shouldIntercept(event.request)) return;
  event.respondWith(fetch(event.request));
});
