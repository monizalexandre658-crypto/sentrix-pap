// Service worker do SentriX: só mostra as notificações dos alertas do carro (Web Push).
// Não guarda páginas em cache: a app continua a vir sempre do servidor.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let msg = { title: "SentriX", body: "Tem um aviso novo na aplicação.", urgent: false, data: {} };
  try { if (event.data) msg = { ...msg, ...event.data.json() }; } catch { /* conteúdo ilegível: aviso genérico */ }
  event.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body,
    icon: "/favicon-192.png",
    badge: "/favicon-48.png",
    tag: msg.data && msg.data.kind ? `sentrix-${msg.data.kind}-${msg.data.vehicleId || ""}` : undefined,
    renotify: true,
    requireInteraction: msg.urgent === true,
    data: msg.data || {},
  }));
});

// Tocar na notificação abre (ou traz para a frente) a aplicação.
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      if ("focus" in c) return c.focus();
    }
    return self.clients.openWindow("/");
  })());
});
