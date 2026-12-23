// 只有公開頁與登入在驗證之前。API 的操作方法沿用既有契約，* 由處理函式分辨。
// 瀏覽器會自己標來源，網頁改不了。命令列和 Mac App 送的沒有這些標頭，照常放行
function outside(req) {
  const { 'sec-fetch-site': site, origin, host, 'x-forwarded-host': via } = req.headers;
  if (site) return site !== 'same-origin' && site !== 'none';
  if (!origin) return false;
  try { return ![host, via].includes(new URL(origin).host); } catch { return true; }
}
export function createRouter({ send, authed, PW, push, TRIAL, TRIAL_NO, trialTarget, serveArtifactView, pageShare }, servePublic) {
  const routes = new Map();
  function on(method, paths, handler) {
    for (const path of [paths].flat()) {
      if (!path.startsWith('/api/') || routes.has(path)) throw new Error('無效或重複的 API ' + path);
      routes.set(path, { method, handler });
    }
  }

  async function dispatch(req, res, u) {
    const path = u.pathname;
    // 共編連結：拿到連結的人只開得到那一頁和修改框（預設關，權限在 page-share.mjs 自己查）
    if (pageShare && path.startsWith('/p/')) return pageShare(req, res, u);
    if (!path.startsWith('/api/') || (path === '/api/login' && req.method === 'POST'))
      return servePublic(req, res, u);
    if (!authed(req)) return send(res, 401, { error: PW ? '要密碼' : '只開放本機或已授權連線', passwordLogin: !!PW });
    if (u.pathname.startsWith('/api/view/') && (req.method === 'GET' || req.method === 'HEAD')) return serveArtifactView(req, res, u);
    // 別的網站、或在沙盒裡打開的頁面，不能拿使用者的身分叫 BridgeCLI 做事（那些頁可能是別人改過的）
    if (!['GET', 'HEAD'].includes(req.method) && outside(req)) return send(res, 403, { error: '這個要求不是從 BridgeCLI 的頁面送來的' });
    // clientlog 接受手機以 sendBeacon 傳來的文字，錄音與上傳是二進位。
    if (req.method === 'POST' && !['/api/clientlog', '/api/upload', '/api/stt'].includes(path)
        && (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json')
      return send(res, 415, { error: 'json only' });
    if (u.pathname.startsWith('/api/push/') && !push) return send(res, 404, { error: '未啟用推播' });
    const route = routes.get(path);
    if (!route || (route.method !== '*' && route.method !== req.method))
      return send(res, 404, { error: 'not found' });
    return route.handler(req, res, u);
  }

  async function handleRequest(req, res) {
    try {
      return await dispatch(req, res, new URL(req.url, 'http://x'));
    } catch (e) {
      const denied = TRIAL && e.message === TRIAL_NO;
      if (!denied) console.error(new Date().toISOString(), e);
      if (res.headersSent) return res.destroy();
      return send(res, denied ? 403 : 500, { error: String(e.message || e) });
    }
  }
  // 寫入前查目前窗格的歸屬。正式版仍由操作本身查詢當前對話。
  async function checkedTarget(key, need) {
    if (!TRIAL) return false;
    const target = await trialTarget(key);
    if (!target || (need === 'closed' && !target.closed) || (need === 'terminal' && !target.t))
      throw new Error(TRIAL_NO);
    return target;
  }
  return { on, handleRequest, checkedTarget };
}
