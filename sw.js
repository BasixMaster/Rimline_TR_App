// Offline support: network first, so a new version shows at once, and the stored copy when there is no network.
const CACHE = 'rimline-tr-v12';
const FILES = ['index.html', 'style.css', 'theme.js', 'shell.mjs', 'app.mjs', 'protocol.mjs', 'transport.mjs', 'engine.mjs', 'dsp.mjs', 'demo-guitar.mjs', 'demo-song.mp3', 'studio-worklet.js', 'takes.mjs', 'view-guide.mjs', 'view-device.mjs', 'strokes.mjs', 'view-percussion.mjs',
    'view-sound.mjs', 'view-tuner.mjs', 'view-record.mjs', 'click.mjs', 'view-metronome.mjs', 'view-layers.mjs', 'view-autoeq.mjs', 'profile.mjs', 'match.mjs', 'loop-send.mjs', 'view-match.mjs', 'firmware-file.mjs', 'view-update.mjs', 'view-library.mjs', 'view-profile.mjs', 'manifest.webmanifest', 'icon.svg', 'guitar.svg', 'guitar-wide.svg', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
const base = new URL('./', self.location.href);
const names = new Set(FILES);
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(f => new Request(new URL(f, base), { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('rimline-tr-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (event.request.method !== 'GET' || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
    const name = url.pathname.slice(base.pathname.length) || 'index.html';
    if (!names.has(name)) return;
    event.respondWith((async () => {
        const cache = await caches.open(CACHE), key = new URL(name, base).href;
        try {
            const response = await fetch(event.request, { cache: 'no-cache' });
            if (response.ok) await cache.put(key, response.clone());
            return response;
        } catch { return await cache.match(key) || new Response('Open Rimline TR once with a network connection first.', { status: 503 }); }
    })());
});
