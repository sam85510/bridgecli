export function registerNotifications(on, {
  APP_NAME, CFG, MAC_MUTE, appOnly, body, directLocal, macMuted, onThisMac, push, send
}) {
  on('*', '/api/push/key', async function handlePushKey(req, res, u) {
    return send(res, 200, { key: push.publicKey() });
  });


  on('POST', '/api/push/sub', async function handlePushSub(req, res, u) {
    push.addSubscription({ ...(await body(req)), ua: String(req.headers['user-agent'] || '').slice(0, 300), local: directLocal(req), at: Date.now() }); return send(res, 200, { ok: true });
  });

  // 只給這台 Mac 的 BridgeCLI App 用（本機直連＋自訂標頭，網頁跨站送不出這個標頭）
  on('*', '/api/push/devices', async function handlePushDevices(req, res, u) {
    if (!appOnly(req)) return send(res, 403, { error: '只給 BridgeCLI Mac App 用' });
    return send(res, 200, { muted: macMuted(), until: MAC_MUTE.until, list: push.listSubscriptions().map(s => {
      const host = (() => { try { return new URL(s.endpoint).host; } catch { return ''; } })();
      return { id: push.deviceId(s.endpoint), host, token: /push\.apple\.com$/.test(host) ? '' : String(s.endpoint).split('/').pop().slice(0, 200),
        local: s.local === true, mac: s.mac === true, ua: s.ua || '', at: s.at || 0 };
    }) });
  });

  on('POST', '/api/push/mute', async function handlePushMute(req, res, u) {
    if (!appOnly(req)) return send(res, 403, { error: '只給 BridgeCLI Mac App 用' });
    const b = await body(req);
    const ttl = Math.min(600, Math.max(10, Number(b.ttl) || 90));
    MAC_MUTE.until = b.on === true ? Date.now() + ttl * 1000 : 0;
    const ids = Array.isArray(b.mac) ? b.mac.filter(x => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x)).slice(0, 50) : [];
    const marked = ids.length ? push.markDevices(ids, { mac: true }) : 0;
    return send(res, 200, { muted: macMuted(), until: MAC_MUTE.until, marked, mac: push.listSubscriptions().filter(onThisMac).length });
  });


  on('POST', '/api/push/test', async function handlePushTest(req, res, u) {
    if (CFG.push.testMode !== 'broadcast') return send(res, 404, { error: 'not found' });
    const ep = String((await body(req)).endpoint || '');
    if (!ep) return send(res, 400, { error: '缺少這台裝置的通知訂閱，請先打開通知' });
    if (!push.listSubscriptions().some(s => s.endpoint === ep)) return send(res, 404, { error: '這台裝置還沒登記通知，請重新打開通知' });
    const r = await push.sendToAll({ title: APP_NAME, body: '通知打開了，之後做完或要你決定會跳這種通知', key: 'test', url: '/' }, { skip: s => s.endpoint !== ep || (macMuted() && onThisMac(s)) }); // Mac App 設「只跳 BridgeCLI」時，這台 Mac 的瀏覽器照樣不跳
    return send(res, 200, { results: r.filter(x => x.endpoint === ep).map(x => x.status) });
  });
}
