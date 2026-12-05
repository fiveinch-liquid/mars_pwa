// マルスシミュレーター PWA の Service Worker。
// 画面・Pyodide・marsapp をまとめてキャッシュし、オフラインでも動くようにする。
// 新しい版（このファイルが変わったもの）は入れ替えの準備ができると画面に知らせ、利用者の操作で入れ替える。
// サイトの公開はタグ（v1.00 など）を push したときだけなので、新しい版が出るのは新しいタグを出したとき。

// BUILD-START（ビルドで書き換える。手で直さない）
const VERSION = 'v1.01';
const BUILD = '4f44c993242c';
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './js/api.js',
  './js/app.js',
  './js/ticket.js',
  './js/worker.js',
  './py/marsapp.zip',
  './pyodide/package.json',
  './pyodide/pyodide-lock.json',
  './pyodide/pyodide.asm.mjs',
  './pyodide/pyodide.asm.wasm',
  './pyodide/pyodide.mjs',
  './pyodide/python_stdlib.zip',
  './build.json',
];
// BUILD-END

const PREFIX = 'mars-pwa-';
const CACHE = `${PREFIX}${VERSION}-${BUILD}`;

self.addEventListener('install', (event) => {
  // ブラウザの HTTP キャッシュを使わずに取る（配信側は数分キャッシュさせるので、前の版を入れてしまわないように）
  const requests = PRECACHE.map((url) => new Request(url, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(requests)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'skipWaiting') self.skipWaiting();
  // 画面が「新しい版（v1.01）があります」と出すため、待っている Service Worker の版を返す
  else if (event.data && event.data.type === 'version' && event.ports[0]) {
    event.ports[0].postMessage({ version: VERSION, build: BUILD });
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    // 画面（index.html）は ?selftest などの検索文字列を無視して引く
    const hit = await cache.match(req, { ignoreSearch: req.mode === 'navigate' });
    if (hit) return hit;
    return fetch(req);
  })());
});
