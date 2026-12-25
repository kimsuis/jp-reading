/* 오프라인: 인터넷이 되면 새것을 받아 저장하고, 안 되거나 3초 안에 안 오면 저장해 둔 것으로 연다. */
const CACHE = "read-v1";
const FILES = ["./", "assets/app.css", "assets/app.js", "data/meta.json", "data/notes.bin"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith("read-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

// ?v= 뒤의 번호가 달라도 같은 파일로 본다. 옛 해설 파일도 같은 비밀번호로 열린다
async function own(req, wait) {
  const c = await caches.open(CACHE), kept = await c.match(req, { ignoreSearch: true });
  const net = fetch(req).then(async r => {
    if (r.ok) { const copy = r.clone(); await c.delete(req, { ignoreSearch: true }); await c.put(req, copy); }
    return r;
  });
  wait(net.catch(() => {}));
  if (!kept) return net;
  const late = new Promise(done => setTimeout(done, 3000, kept));
  return Promise.race([net.then(r => (r.ok ? r : kept), () => kept), late]);
}
async function font(req) {
  const c = await caches.open(CACHE), kept = await c.match(req);
  if (kept) return kept;
  const r = await fetch(req);
  if (r.ok || r.type === "opaque") await c.put(req, r.clone());
  return r;
}
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET") return;
  const u = new URL(e.request.url);
  if (u.origin === location.origin) e.respondWith(own(e.request, p => e.waitUntil(p)));
  else if (/^fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) e.respondWith(font(e.request));
});
