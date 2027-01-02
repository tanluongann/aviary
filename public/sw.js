// Aviary's PWA shell: the door and its assets are cached so an installed app opens instantly; the
// API, auth flow and event stream are never touched. Bump VERSION when the shell policy changes.
const VERSION = "aviary-2027-01-02-3";
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const SHELL_URLS = [
  "/",
  "/manifest.webmanifest",
  "/icons/icon-192.png?v=7",
  "/icons/icon-512.png?v=7",
  "/icons/maskable-512.png?v=7",
  "/icons/apple-touch-icon.png?v=7",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await Promise.all(
        SHELL_URLS.map(async (url) => {
          try {
            const response = await fetch(url, { cache: "reload" });
            if (response.ok) await cache.put(url, response);
          } catch {
            /* one missing icon must not block the install */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

// Web Push from the bridge. The bridge only sends a session notice; a visible, focused Aviary
// window already shows the turn, so it is not interrupted.
self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Aviary", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const watching = windows.some(
        (client) => client.focused && (client.visibilityState === undefined || client.visibilityState === "visible"),
      );
      if (watching) return;
      await self.registration.showNotification(data.title || "Aviary", {
        body: data.body || "Open Aviary.",
        icon: "/icons/icon-192.png?v=7",
        badge: "/icons/icon-192.png?v=7",
        ...(data.tag ? { tag: data.tag } : {}),
        data: { url: data.url || "/" },
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || "/", self.location.origin).toString();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((client) => client.url.startsWith(self.location.origin));
      if (existing) {
        await existing.focus();
        try {
          await existing.navigate(url);
          return;
        } catch {
          /* navigate is not allowed on every client; fall through to a new window */
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept the bridge's API, auth, streams, health or enrollment.
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname === "/healthz" ||
    url.pathname === "/health" ||
    url.pathname === "/enroll"
  ) {
    return;
  }
  if (request.headers.get("accept")?.includes("text/event-stream")) return;

  // A launch or reload is the shell: network first so a deploy lands, cache only when offline.
  if (request.mode === "navigate" || request.destination === "document") {
    event.respondWith(
      (async () => {
        try {
          const response = await fetch(request);
          if (response.ok) {
            const cache = await caches.open(SHELL);
            await cache.put("/", response.clone());
          }
          return response;
        } catch {
          return (await caches.match("/")) ?? Response.error();
        }
      })(),
    );
    return;
  }

  // Hashed build assets, icons and the manifest: cache first, then fill for the next launch.
  if (
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest"
  ) {
    event.respondWith(
      (async () => {
        const hit = await caches.match(request);
        if (hit) return hit;
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(RUNTIME);
          await cache.put(request, response.clone());
        }
        return response;
      })(),
    );
  }
});
