// 只有公開頁與登入在驗證之前。API 的操作方法沿用既有契約，* 由處理函式分辨。
export function createRouter({ send, authed, PW, push, TRIAL, TRIAL_NO, trialTarget, serveArtifactView }, servePublic) {
  const routes = new Map();
  function on(method, paths, handler) {
    for (const path of [paths].flat()) {
      if (!path.startsWith('/api/') || routes.has(path)) throw new Error('無效或重複的 API ' + path);
      routes.set(path, { method, handler });
    }
  }

  async function dispatch(req, res, u) {
    const path = u.pathname;
    if (!path.startsWith('/api/') || (path === '/api/login' && req.method === 'POST'))
      return servePublic(req, res, u);
    if (!authed(req)) return send(res, 401, { error: PW ? '要密碼' : '只開放本機或已授權連線', passwordLogin: !!PW });
    if (u.pathname.startsWith('/api/view/') && (req.method === 'GET' || req.method === 'HEAD')) return serveArtifactView(req, res, u);
    // clientlog 接受手機以 sendBeacon 傳來的文字，錄音與上傳是二進位。
    if (req.method === 'POST' && !['/api/clientlog', '/api/upload', '/api/stt'].includes(path)
        && !(req.headers['content-type'] || '').includes('application/json'))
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
