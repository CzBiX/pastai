// Loaded into the generated service worker, see `importScripts` in vite.config.ts.
// Notifications are shown by web/src/state/notifications.ts; their data is the address to open.
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil(show(event.notification.data));
});

async function show(path) {
  const [page] = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  if (!page) return self.clients.openWindow(path);
  page.postMessage({ open: path });
  return page.focus();
}
