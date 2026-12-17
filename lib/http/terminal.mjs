export function registerTerminal(on, {
  TRIAL, TTYOFF, askSig, body, capture, findSession, send, sleep, tm, touchSchedule,
  checkedTarget
}) {
  // CLI 分頁換成真終端機
  // 畫面：一直把 tmux 現在的畫面（含顏色、游標位置）推給網頁；按鍵：網頁每按一個鍵就原封不動送進 tmux
  on('*', '/api/tty', async function handleTty(req, res, u) {
    const s = await findSession(u.searchParams.get('key'));
    if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    res.write(': ok\n\n');
    let last = '', alive = true, idle = 0;
    const cid = String(u.searchParams.get('cid') || '').slice(0, 40);
    req.on('close', () => { alive = false; TTYOFF.delete(cid); });
    while (alive) {
      try {
        const pos = await tm(s.t, ['display-message', '-p', '-t', s.t.pane, '#{cursor_x},#{cursor_y},#{pane_width},#{pane_height},#{cursor_flag},#{history_size}']);
        const [x, y, w, h, cur, hist] = pos.stdout.trim().split(',').map(Number);
        // 往上捲（看之前的畫面）：off＝往上幾行，最多到 tmux 留著的最舊那行
        const off = Math.min(TTYOFF.get(cid) || 0, hist || 0);
        const scr = await tm(s.t, ['capture-pane', '-p', '-e', '-N', '-t', s.t.pane, ...(off ? ['-S', String(-off), '-E', String(h - 1 - off)] : [])]);
        const msg = JSON.stringify({ s: scr.stdout.replace(/\n$/, ''), x, y, w, h, cur: off ? 0 : cur, off, hist });
        if (msg !== last) { last = msg; idle = 0; res.write('data: ' + msg + '\n\n'); }
        else if (++idle % 75 === 0) res.write(': ping\n\n');
      } catch { res.write('event: gone\ndata: {}\n\n'); break; }
      await sleep(idle > 25 ? 600 : 150);
    }
    return res.end();
  });

  on('POST', '/api/tty/scroll', async function handleTtyScroll(req, res, u) {
    const b = await body(req);
    const cid = String(b.cid || '').slice(0, 40);
    if (cid) TTYOFF.set(cid, Math.max(0, Math.min(10000, Math.round(Number(b.off) || 0))));
    return send(res, 200, { ok: true });
  });

  on('POST', '/api/tty/in', async function handleTtyIn(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    const s = TRIAL ? target : await findSession(b.key);
    if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
    const d = String(b.d || '');
    if (!d || d.length > 8192) return send(res, 400, { error: '沒有字或太長' });
    touchSchedule(b.key);
    const hex = [...Buffer.from(d, 'utf8')].map(n => n.toString(16).padStart(2, '0'));
    for (let i = 0; i < hex.length; i += 512) await tm(s.t, ['send-keys', '-t', s.t.pane, '-H', ...hex.slice(i, i + 512)]);
    return send(res, 200, { ok: true });
  });

  on('POST', '/api/tty/size', async function handleTtySize(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    const s = TRIAL ? target : await findSession(b.key);
    if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
    const cols = Math.max(30, Math.min(300, Number(b.cols) || 0)), rows = Math.max(10, Math.min(120, Number(b.rows) || 0));
    await tm(s.t, ['resize-window', '-t', s.t.pane, '-x', String(cols), '-y', String(rows)]).catch(e => { if (TRIAL) throw e; });
    return send(res, 200, { ok: true, cols, rows });
  });

  on('*', '/api/screen', async function handleScreen(req, res, u) {
    const s = await findSession(u.searchParams.get('key'));
    if (!s?.t) return send(res, 400, { error: '這個對話不在終端機裡' });
    const text = await capture(s.t, 300);
    return send(res, 200, { text, ask: askSig(text) });
  });
}
