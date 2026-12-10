self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    return;
  }
  if (!payload || typeof payload.title !== 'string') return;

  event.waitUntil(self.registration.showNotification(payload.title, {
    body: payload.body,
    tag: payload.key,
    data: { url: payload.url || '/' },
  }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    // 已有同一頁面時直接切回，否則開啟通知指定的網址。
    const url = new URL(event.notification.data?.url || '/', self.registration.scope).href;
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = windows.find((windowClient) => windowClient.url === url);
    if (client) return client.focus();
    return self.clients.openWindow(url);
  })());
});
