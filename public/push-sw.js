// Notificările push (vin de la funcția din Supabase, și cu aplicația închisă).
// Încărcat în service worker-ul generat de Workbox (vezi vite.config.ts → workbox.importScripts).
self.addEventListener('push', (event) => {
  let d = {};
  try {
    d = event.data ? event.data.json() : {};
  } catch {
    d = { body: event.data ? event.data.text() : '' };
  }
  const icon = new URL('icon-192.png', self.registration.scope).href;
  event.waitUntil(
    self.registration.showNotification(d.title || 'Print 3D', {
      body: d.body || '',
      icon,
      badge: icon,
      tag: d.tag,
      data: { url: new URL(d.url || './', self.registration.scope).href },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || self.registration.scope;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          if ('navigate' in c) c.navigate(url).catch(() => undefined);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
