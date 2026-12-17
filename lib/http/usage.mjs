export function registerUsage(on, {
  UORDF, body, send, usage, usageDetail, usageOrder, usageResume, writeJSONAtomic
}) {
  on('*', '/api/usage', async function handleUsage(req, res, u) {
    return send(res, 200, { usage: await usage(), order: usageOrder(), autoResume: usageResume.enabled });
  });

  on('POST', '/api/usage-resume', async function handleUsageResume(req, res, u) {
    const b = await body(req);
    if (typeof b?.enabled !== 'boolean') return send(res, 400, { error: '設定格式不對' });
    usageResume.set(b.enabled);
    return send(res, 200, { enabled: usageResume.enabled });
  });

  on('POST', '/api/usage-order', async function handleUsageOrder(req, res, u) {

    const b = await body(req), order = Array.isArray(b.order) ? b.order.filter(n => typeof n === 'string' && n.length <= 80).slice(0, 50) : null;
    if (!order) return send(res, 400, { error: '順序格式不對' });
    writeJSONAtomic(UORDF, { order, at: Date.now() }); return send(res, 200, { ok: true, order });
  });

  on('*', '/api/usage-detail', async function handleUsageDetail(req, res, u) {
    const n = Number(u.searchParams.get('days'));
    return send(res, 200, await usageDetail([7, 30, 90].includes(n) ? n : 7));
  });
}
