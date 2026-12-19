/**
 * HELA BEEK (هلا بيك) — Service Worker
 * Handles external OS notifications for Hala Code (هلا كودي) incoming calls
 * with actions: رد (accept) / رفض (reject).
 */

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('notificationclick', event => {
  const action = event.action || 'open';
  const data = event.notification?.data || {};
  const callId = data.callId || '';
  event.notification.close();

  const targetAction = action === 'reject' ? 'reject' : (action === 'accept' ? 'accept' : 'open');
  const targetUrl = `./?hala_call_id=${encodeURIComponent(callId)}&hala_action=${encodeURIComponent(targetAction)}`;

  event.waitUntil((async () => {
    const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of allClients) {
      try {
        if ('focus' in client) await client.focus();
        client.postMessage({
          type: 'HALA_CALL_ACTION',
          action: targetAction,
          callId
        });
        return;
      } catch (_) {}
    }
    if (self.clients.openWindow) {
      await self.clients.openWindow(targetUrl);
    }
  })());
});

self.addEventListener('notificationclose', () => {});
