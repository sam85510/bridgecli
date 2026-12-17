import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';

export function registerSpeech(on, {
  DATA, STT_WHY, send, stamp, sttRun, sttState, warmSpeech
}) {
  on('POST', '/api/stt/warm', async function handleSttWarm(req, res, u) {
    return send(res, 200, { ok: warmSpeech() });
  });

  on('POST', '/api/stt', async function handleStt(req, res, u) {
    if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return send(res, 403, { error: '不收外站' });
    { const st = sttState(); if (!st.ready) return send(res, 503, { error: STT_WHY[st.why] || '這台電腦沒設定語音模型', code: 'offline', why: st.why }); }
    const ext = /mp4|m4a|aac/.test(req.headers['content-type'] || '') ? '.m4a' : /ogg/.test(req.headers['content-type'] || '') ? '.ogg' : '.webm';
    const dir = path.join(DATA, 'stt');
    await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
    const dest = path.join(dir, `${stamp()}-${crypto.randomBytes(3).toString('hex')}${ext}`);
    const chunks = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > 30e6) return send(res, 413, { error: '錄音太長' }); chunks.push(c); }
    await fsp.writeFile(dest, Buffer.concat(chunks), { mode: 0o600 });
    try { return send(res, 200, { text: await sttRun(dest) }); }
    catch (err) { const st = sttState(); if (!st.ready) return send(res, 503, { error: STT_WHY[st.why] || String(err.message || err), code: 'offline', why: st.why }); return send(res, 500, { error: String(err.message || err) }); }
    finally { fsp.unlink(dest).catch(() => {}); }
  });
}
