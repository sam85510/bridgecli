// 英文介面用 /sw.js?lang=en 註冊：把固定的幾句換成英文，對話內容不動
const EN = new URL(self.location.href).searchParams.get('lang') === 'en';
const PUSH_EN = [['在等你決定（要不要允許）', 'Needs your approval'], ['在問你：', 'Asking you: '], ['做完了：', 'Done: '], ['通知打開了，之後做完或要你決定會跳這種通知', 'Notifications are on. You will see one like this when a session is done or needs you.']];
const pushText = (s) => { if (!EN || typeof s !== 'string') return s; const r = PUSH_EN.find(([zh]) => s.startsWith(zh)); return r ? r[1] + s.slice(r[0].length) : s; };

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    return;
  }
  if (!payload || typeof payload.title !== 'string') return;

  event.waitUntil(self.registration.showNotification(payload.title, {
    body: pushText(payload.body),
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
