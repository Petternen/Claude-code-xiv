/**
 * Makes the app work without a connection. The build fills in the list of files.
 * The app itself is stored at once; views and map tiles are kept as they are seen, oldest out first.
 */
const FILES = self.__FILES__;
const APP = 'utsikt-app-' + self.__VERSION__;
const LIMITS = { 'utsikt-hoyder': 160, 'utsikt-bilder': 400, 'utsikt-fliser': 2500 };
const TILE = /^(https:\/\/cache\.kartverket\.no\/.*\/webmercator\/)(\d+)\/(\d+)\/(\d+)\.png$/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(APP).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('utsikt-app-') && n !== APP).map((n) => caches.delete(n))))
      .then(() => self.clients.claim()),
  );
});

function storeFor(url) {
  if (url.hostname === 'wcs.geonorge.no') return 'utsikt-hoyder';
  if (TILE.test(url.href)) return 'utsikt-fliser';
  if (url.hostname === 'wms.geonorge.no' || url.hostname === 'wms.nibio.no' || (url.hostname === 's3.amazonaws.com' && url.pathname.startsWith('/elevation-tiles-prod/'))) return 'utsikt-bilder';
  return null;
}

// Files are found by address alone. Servers that vary their answer by headers would otherwise hide them.
const BY_URL = { ignoreVary: true };

const puts = {};
async function keep(name, request, response) {
  // The services report errors as XML with status 200; those must never be stored.
  if (!response.ok || /xml|html/.test(response.headers.get('content-type') || '')) return;
  const cache = await caches.open(name);
  await cache.put(request, response);
  puts[name] = (puts[name] || 0) + 1;
  if (puts[name] % 20) return;
  const keys = await cache.keys();
  await Promise.all(keys.slice(0, Math.max(0, keys.length - LIMITS[name])).map((k) => cache.delete(k)));
}

/** Enlarges the part of a coarser stored tile that covers the missing one. */
async function enlarge(href) {
  const [, root, z, y, x] = TILE.exec(href).map((v, i) => (i > 1 ? Number(v) : v));
  for (let up = 1; up <= 5 && z - up >= 4; up++) {
    const hit = await caches.match(`${root}${z - up}/${y >> up}/${x >> up}.png`, BY_URL);
    if (!hit) continue;
    const bmp = await createImageBitmap(await hit.blob());
    const c = new OffscreenCanvas(256, 256);
    const s = bmp.width / 2 ** up;
    c.getContext('2d').drawImage(bmp, (x % 2 ** up) * s, (y % 2 ** up) * s, s, s, 0, 0, 256, 256);
    return new Response(await c.convertToBlob(), { headers: { 'content-type': 'image/png' } });
  }
  return null;
}

async function data(name, e) {
  const { request } = e;
  const hit = await caches.match(request.url, BY_URL);
  if (hit) return hit;
  try {
    const r = await fetch(request);
    e.waitUntil(keep(name, request.url, r.clone()).catch(() => {}));
    return r;
  } catch (error) {
    const bigger = name === 'utsikt-fliser' && !request.signal.aborted ? await enlarge(request.url).catch(() => null) : null;
    if (bigger) return bigger;
    throw error;
  }
}

self.addEventListener('fetch', (e) => {
  const { request } = e;
  if (request.method !== 'GET' || request.cache === 'no-store') return;
  const url = new URL(request.url);
  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.open(APP).then(async (c) => (await c.match(request.mode === 'navigate' ? './' : request, { ...BY_URL, ignoreSearch: true })) || fetch(request)),
    );
    return;
  }
  const name = storeFor(url);
  if (name) e.respondWith(data(name, e));
});
