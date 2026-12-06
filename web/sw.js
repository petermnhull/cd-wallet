// Keeps a copy of CD Wallet's own files, so the installed app still opens when web/serve.sh isn't running.
// The server always wins when it's up, so changes show on the next reload; the copy is only for when it's down.
const CACHE = "cd-wallet";

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || e.request.method !== "GET") return;
  // Keyed by path, so the login redirect's ?code=… still finds the page.
  const key = url.pathname;
  e.respondWith(
    fetch(e.request, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          e.waitUntil(caches.open(CACHE).then((cache) => cache.put(key, copy)));
        }
        return res;
      })
      .catch(async () => (await caches.match(key)) ?? Response.error()),
  );
});
