/*
 * Lets PrismGEO be installed as an app and shows a page of its own without a connection.
 * It keeps that one page and nothing else: results, answers and keys are never stored on the phone.
 */
const CACHE = "prismgeo-offline-1";
const OFFLINE = "/offline.html";

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.add(new Request(OFFLINE, { cache: "reload" }))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith("prismgeo-") && name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Only pages being opened. Signing in and out, downloads and data go straight to the network
  if (request.mode !== "navigate" || request.method !== "GET") return;
  if (/^\/(api|cdn-cgi)\//.test(new URL(request.url).pathname)) return;
  event.respondWith(fetch(request).catch(async () => (await caches.match(OFFLINE)) || Response.error()));
});
