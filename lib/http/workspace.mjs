import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

export function registerWorkspace(on, {
  ArtifactInputError, CFG, CONFIG_FILE, DIR, HOME, LEGACY_UPLOADS, SCHEDULE_FILE, ScheduleInputError,
  UPLOADS, WORKSPACES, artifactView, body, deleteSchedule, directLocal, editSecs, localPath,
  loginFile, pipeSafe, pwFile, readArtifactState, readSchedules, saveSchedule, scheduleInput,
  scheduleView, secOrder, send, stamp, startArtifactScan, startSchedule, updateArtifactState
}) {
  on('*', ['/api/artifacts', '/api/artifacts/state'], async function handleArtifacts(req, res, u) {
    if (!directLocal(req) && req.headers['x-local'] !== '1') return send(res, 403, { error: '請從 BridgeCLI 網頁管理頁面' });
    if (req.method === 'GET' && u.pathname === '/api/artifacts') {
      startArtifactScan();
      return send(res, 200, artifactView(readArtifactState()));
    }
    if (req.method !== 'POST' || u.pathname !== '/api/artifacts/state') return send(res, 405, { error: '這個方式不能操作頁面' });
    let b;
    try { b = await body(req); } catch { return send(res, 400, { error: '頁面資料格式有誤或太長' }); }
    try { return send(res, 200, updateArtifactState(b)); }
    catch (e) {
      if (e instanceof ArtifactInputError) return send(res, 400, { error: e.message });
      throw e;
    }
  });

  on('*', ['/api/schedules', '/api/schedules/delete', '/api/schedules/run'], async function handleSchedules(req, res, u) {
    if (!directLocal(req) && req.headers['x-local'] !== '1') return send(res, 403, { error: '請從 BridgeCLI 網頁操作排程' });
    if (req.method === 'GET' && u.pathname === '/api/schedules') {
      const now = Date.now();
      return send(res, 200, {
        list: readSchedules().schedules.map(s => scheduleView(s, now)),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    }
    if (req.method !== 'POST') return send(res, 405, { error: '這個方式不能操作排程' });
    let b;
    try { b = scheduleInput(await body(req)); }
    catch (e) { return send(res, 400, { error: e instanceof ScheduleInputError ? e.message : '排程資料格式有誤或太長' }); }
    try {
      if (u.pathname === '/api/schedules') return send(res, 200, { schedule: saveSchedule(b) });
      if (u.pathname === '/api/schedules/run') return send(res, 200, await startSchedule(b.id));
      deleteSchedule(b);
      return send(res, 200, { ok: true });
    } catch (e) {
      if (e instanceof ScheduleInputError) return send(res, 400, { error: e.message });
      throw e;
    }
  });

  on('*', '/api/dirimgs', async function handleDirimgs(req, res, u) {
    // 回覆裡寫到資料夾（例 open "…/資料夾"）：列出裡面的圖，網頁直接排小圖。範圍跟 /api/file 一樣
    let d = String(u.searchParams.get('p') || '');
    if (!d.startsWith('/')) return send(res, 400, { error: '位置不對' });
    try { d = fs.realpathSync(d); } catch { return send(res, 404, { error: '找不到這個資料夾' }); }
    const roots = [HOME, ...WORKSPACES.map(w => w.path), ...(CFG.fileRoots || []).map(localPath)];
    if (!roots.some(r => d.startsWith(r + path.sep)) || d.split(path.sep).some(seg => seg.startsWith('.'))) return send(res, 403, { error: '這個位置不開放' });
    let names = [];
    try { names = (await fsp.readdir(d)).filter(n => !n.startsWith('.') && /\.(png|jpe?g|gif|webp|heic)$/i.test(n)); } catch { return send(res, 404, { error: '找不到這個資料夾' }); }
    const st = await Promise.all(names.map(async n => [n, (await fsp.stat(path.join(d, n)).catch(() => null))?.mtimeMs || 0]));
    return send(res, 200, { dir: d, list: st.sort((x, y) => y[1] - x[1]).slice(0, 24).map(x => x[0]) });
  });

  function streamFile(req, res, st, h, f) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec((req.headers.range || '').trim());
    if (m && (m[1] || m[2])) {
      let a = m[1] === '' ? Math.max(0, st.size - Number(m[2])) : Number(m[1]);
      let b = m[1] !== '' && m[2] !== '' ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (!st.size || a > b || a >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...h, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
      if (req.method==='HEAD') return res.end();
      return pipeSafe(fs.createReadStream(f, { start: a, end: b }), res);
    }
    res.writeHead(200, { ...h, 'content-length': st.size });
    if (req.method==='HEAD') return res.end();
    return pipeSafe(fs.createReadStream(f), res);
  }

  on('*', '/api/file', async function handleFile(req, res, u) {
    // 對話裡提到的圖片、影片、網頁、PDF，手機直接點開看。只給看得懂的檔案類型；隱藏資料夾不給（上傳區例外）
    const TYPES = { shortcut: 'application/octet-stream', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', svg: 'image/svg+xml', mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', pdf: 'application/pdf', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', srt: 'text/plain; charset=utf-8', json: 'text/plain; charset=utf-8', csv: 'text/plain; charset=utf-8' };
    let f = String(u.searchParams.get('p') || '');
    const ext = (f.split('.').pop() || '').toLowerCase();
    if (!f.startsWith('/') || !Object.hasOwn(TYPES,ext)) return send(res, 400, { error: '這種檔案不能開' });
    try { f = fs.realpathSync(f); } catch { return send(res, 404, { error: '找不到這個檔（可能搬走或刪了）' }); }
    const secrets = [CONFIG_FILE, ...(fs.readdirSync(DIR).filter(n => /^config\..+\.json$/.test(n)).map(n => path.join(DIR, n))), SCHEDULE_FILE, pwFile, loginFile].flatMap(file => {
      if (!file) return [];
      try { return [fs.realpathSync(file)]; } catch { return []; }
    });
    // Mac 磁碟不分大小寫：CONFIG.JSON 也是同一個檔，比對一律轉小寫
    if (secrets.some(x => x.toLowerCase() === f.toLowerCase())) return send(res, 403, { error: '這個檔案不開放' });
    const roots = [HOME, ...WORKSPACES.map(w => w.path), ...(CFG.fileRoots || []).map(localPath)];
    const okRoot = [UPLOADS, ...LEGACY_UPLOADS].some(dir => f.startsWith(dir + path.sep)) ||
      (roots.some(dir => f.startsWith(dir + path.sep)) && !f.split(path.sep).some(seg => seg.startsWith('.')));
    if (!okRoot) return send(res, 403, { error: '這個位置的檔不開放' });
    let st; try { st = await fsp.stat(f); } catch { return send(res, 404, { error: '找不到這個檔' }); }
    if (!st.isFile()) return send(res, 400, { error: '不是檔案' });
    const h = { 'content-type': TYPES[ext], 'cache-control': 'private, max-age=60', 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'content-disposition': ext === 'shortcut' ? `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(f))}` : 'inline' };
    // 網頁、svg 關在沙盒裡跑，碰不到這個程式
    if (/html?|svg/.test(ext)) h['content-security-policy'] = 'sandbox allow-scripts allow-popups';
    return streamFile(req, res, st, h, f);
  });

  on('*', '/api/sections', async function handleSections(req, res, u) {
    return send(res, 200, { sections: await secOrder() });
  });

  on('POST', '/api/secs', async function handleSecs(req, res, u) {
    try { return send(res, 200, await editSecs(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); }
  });

  on('POST', '/api/upload', async function handleUpload(req, res, u) {
    // 上傳不是 JSON，改擋跨站：一定要同站送來（Sec-Fetch-Site）
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, { error: '不收外站' });
    const name = String(u.searchParams.get('name') || 'file').replace(/[\/\\:\0]/g, '_').slice(-80);
    const dir = UPLOADS;
    await fsp.mkdir(dir, { recursive: true });
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 30e6) return send(res, 413, { error: '檔案太大（上限 30MB）' }); chunks.push(c); }

    const buf = Buffer.concat(chunks), st = stamp();
    let dest;
    for (let i = 1; ; i++) {
      dest = path.join(dir, `${st}${i > 1 ? '-' + i : ''}-${name}`);
      try { await fsp.writeFile(dest, buf, { flag: 'wx' }); break; }
      catch (e) { if (e.code !== 'EEXIST' || i > 999) throw e; }
    }
    return send(res, 200, { path: dest });
  });
}
