import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';

// 網頁還開著、主機升級：舊編號對不出是不是同一個視窗
const OLD_ID = '主機更新過，認不出是不是原本那個視窗，這句沒送出。請從清單重新打開對話，核對後再送';

export function registerCommands(on, {
  ACCOUNTS, ANSWERED, CFG, CMDS, KEYLOCK, KEYS, LIVE, SOCKET, TOO_OLD, TRIAL, TRIAL_NO, WAKING, askSig,
  available, body, capture, compactInfo, compactSet, deliver, doneRows, findSession, otherCommand, otherCompact,
  kickQueue, movedKey, oldNewId, otherModels, otherStatus, otherWindows, paste, pendT, pending, qDone, qPush, queuedIn, saveQueue, send, setupQuestion, tm, tooOld, unlinking,
  touchSchedule, trialMay, checkedTarget, usageSend, visiblePane, wakeSession, withCfgLock
}) {
  on('GET', '/api/models', async function handleModels(req, res, u) {
    const kind = u.searchParams.get('kind'), a = ACCOUNTS[u.searchParams.get('acct') || ''];
    if (!['codex', 'gemini'].includes(kind) || !available(a) || a.provider !== kind)
      return send(res, 400, { error: '帳號與 CLI 不符或尚未安裝' });
    try {
      const models = await otherModels(a);
      const key = u.searchParams.get('key');
      const s = key?.startsWith(a.id + ':') ? await findSession(key).catch(() => null) : null;
      const current = s?.t && s.t.sock === SOCKET ? otherStatus(models, await capture(s.t, 8)) : {};
      return send(res, 200, { models, ...current });
    } catch (e) { return send(res, 400, { error: e.message }); }
  });

  async function providerCompact(res, a, b, write) {
    if (!available(a)) return send(res, 400, { error: '找不到帳號' });
    if (write && !(await trialMay(b.key))) return send(res, 403, { error: TRIAL_NO });
    if (write && (!otherWindows.includes(b.window) || 'enabled' in b)) return send(res, 400, { error: '請選壓縮時機' });
    try {
      const window = write ? await withCfgLock(() => otherCompact(a, b.window)) : otherCompact(a);
      return send(res, 200, { ok: true, window, windows: otherWindows });
    } catch (e) { return send(res, 400, { error: e.message }); }
  }

  on('*', '/api/compact', async function handleCompact(req, res, u) {

    const key = req.method === 'POST' ? null : u.searchParams.get('key');
    const b = req.method === 'POST' ? await body(req) : { key, model: u.searchParams.get('model') };
    if (req.method === 'POST' && b.now === true) {
      if (typeof b.key !== 'string' || !(await trialMay(b.key))) return send(res,403,{error:TRIAL_NO});
      if (!(await usageSend(b.key,'/compact'))) return send(res,409,{error:'對話忙碌、等你回答或已關閉，未送出壓縮指令'});
      return send(res,200,{submitted:true});
    }
    const a = ACCOUNTS[String(b.key || '').split(':')[0]];
    if (a && ['codex', 'gemini'].includes(a.provider)) {
      return providerCompact(res, a, b, req.method === 'POST');
    }
    try { return send(res, 200, req.method === 'POST' ? await compactSet(b) : compactInfo(b)); } catch (e) { return send(res, 400, { error: e.message }); }
  });

  on('POST', '/api/cmd', async function handleCmd(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    const s = TRIAL ? target : await findSession(b.key);
    if (s?.t && (s.codex || s.gemini)) {
      try {
        if (!(await otherCommand(ACCOUNTS[s.acct], b.cmd, () => capture(s.t, 8))))
          return send(res, 400, { error: '這個指令、模型或思考深度不在可用清單內' });
      } catch (e) { return send(res, 400, { error: e.message }); }
    } else {
      if (!s?.t || !CMDS.has(b.cmd)) return send(res, 400, { error: '不能送這個指令' });
      if (b.cmd.startsWith('/model ') && (!CFG.ui.quickModelChoices || s.codex || s.gemini)) return send(res, 400, { error: '請使用 CLI 的模型選單' });
      if (b.cmd.startsWith('/effort ') && (s.codex || s.gemini)) return send(res, 400, { error: '這家沒有 /effort，請用 CLI 的模型選單' });
      if (b.cmd.startsWith('/autocompact ') && (s.codex || s.gemini)) return send(res, 400, { error: '這家沒有自動壓縮設定' });
    }
    touchSchedule(b.key);
    await paste(s.t, b.cmd);
    return send(res, 200, { ok: true });
  });

  // 對話裡程式碼區塊的「執行」：直接在電腦上跑（不經過對話），回傳輸出
  on('POST', '/api/run', async function handleRun(req, res, u) {
    const b = await body(req);
    const code = String(b.code || '').replace(/\r\n/g, '\n').trim();
    if (!code || code.length > 20000) return send(res, 400, { error: '沒有指令' });
    let cwd = os.homedir();
    try { const c = String(b.cwd || '').replace(/^~(?=\/|$)/, os.homedir()); if (c && fs.statSync(c).isDirectory()) cwd = c; } catch {}
    const sh = process.env.SHELL && fs.existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh';
    const out = await new Promise(resolve => {
      let o = '', done = false;
      const p = spawn(sh, ['-lc', code], { cwd, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
      const add = d => { if (o.length < 8000) o += d; };
      p.stdout.on('data', add); p.stderr.on('data', add);
      const fin = (exit, extra = '') => { if (done) return; done = true; clearTimeout(to); resolve({ exit, out: (o + extra).slice(0, 8000) }); };
      const to = setTimeout(() => { try { p.kill('SIGTERM'); } catch {} fin(null, '\n（跑超過 60 秒，先停掉）'); }, 60000);
      p.on('error', e => fin(null, e.message)); p.on('close', c => fin(c));
    });
    return send(res, 200, { ok: true, cwd, ...out });
  });

  on('POST', '/api/send', async function handleSend(req, res, u) {
    const b = await body(req);
    const text = String(b.text || '').replace(/\r\n/g, '\n').trim();
    if (!text) return send(res, 400, { error: '沒有字' });
    const target = await checkedTarget(b.key);
    // 新網頁每句帶一個固定編號，斷線重送時用同一個：收過、送過、取消過的都不會再做一次。沒帶編號的是舊網頁，走下面原本的路
    if (b.clientId !== undefined) {
      const id = b.clientId;
      if (typeof b.key !== 'string' || typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return send(res, 400, { error: '訊息參數不正確' });
      const known = () => queuedIn(id) || doneRows(id).length;
      if (known()) return send(res, 200, { queued: id, duplicate: true });
      if (tooOld(b.since)) return send(res, 410, { error: TOO_OLD });
      let key = oldNewId(b.key) ? b.key : movedKey(b.key); // 舊編號可能指過兩個不同的程序，搬過也不能拿來認
      const acct = key.split(':')[0], s = TRIAL ? target : await findSession(key);
      if (s?.key) key = s.key; // 用暫時編號找到的：放到它現在的編號底下
      if (known()) return send(res, 200, { queued: id, duplicate: true }); // 查對話的空檔，另一個相同的請求或取消可能先到了
      if (!ACCOUNTS[acct] || unlinking.has(acct)) return send(res, 409, { error: '帳號已解綁或正在解綁' });
      const waking = WAKING.has(key) || (!s?.t && LIVE[key]?.sleep);
      if (!s?.t && !waking) {
        if (oldNewId(key)) return send(res, 409, { error: OLD_ID });
        if (LIVE[key]?.pid) return send(res, 503, { error: '電腦在忙，暫時看不到這個對話' }); // 剛剛還開著：讓網頁等一下再送
        return send(res, 400, { error: '這個對話不能從這裡打字' });
      }
      qPush(key, text, id);
      touchSchedule(key);
      if (waking) wakeSession(key).catch(e => console.error('叫醒失敗，字留在排隊', e.message));
      else kickQueue(key);
      return send(res, 200, { queued: id, ...(waking ? { waking: true } : {}) });
    }

    if (WAKING.has(b.key) || (LIVE[b.key]?.sleep && !(TRIAL ? target : await findSession(b.key))?.t)) {
      try { return send(res, 200, await wakeSession(b.key, text)); } catch (e) { return send(res, 400, { error: '叫不醒：' + e.message }); }
    }
    // deliver checks the live session immediately before sending.
    const at = Date.now(), r = await deliver(b.key, text, target);
    if (r.error && oldNewId(b.key)) return send(res, 409, { error: OLD_ID });
    if (!r.error) touchSchedule(b.key);
    // 舊網頁不看「不確定」，回成功它就當作送到了、把字清掉。回錯誤，字會留在它的輸入框；也記一筆，換裝置看得到
    if (r.uncertain) {
      qDone(movedKey(b.key), crypto.randomBytes(4).toString('hex'), 'uncertain', { text, at });
      saveQueue();
      return send(res, 409, { error: '不確定有沒有送到，字可能已經在終端機裡。請先按上面 CLI 核對，不要直接重送' });
    }
    return send(res, r.error ? 400 : 200, r);
  });

  on('*', '/api/pend/screen', async function handlePendScreen(req, res, u) {
    const t = pendT.get(String(u.searchParams.get('name') || ''));
    if (!t) return send(res, 404, { error: '這個視窗已經不在了' });
    try { return send(res, 200, { text: await visiblePane(t) }); } catch { return send(res, 404, { error: '這個視窗已經不在了' }); }
  });

  on('POST', '/api/pend/key', async function handlePendKey(req, res, u) {
    const b = await body(req), name = String(b.name || ''), t = pendT.get(name);
    if (!t) return send(res, 404, { error: '這個視窗已經不在了' });
    if (b.k === 'kill') { await tm(t, ['kill-session', '-t', name]).catch(() => {}); pendT.delete(name); pending.delete(name); return send(res, 200, { ok: true }); }
    if (typeof b.text==='string' && b.text && setupQuestion(await visiblePane(t))==='登入') {
      await paste(t,b.text.slice(0,4000)); return send(res,200,{ok:true});
    }
    if (!KEYS[b.k]) return send(res, 400, { error: '不能按' });
    await tm(t, ['send-keys', '-t', t.pane, KEYS[b.k]]);
    return send(res, 200, { ok: true });
  });

  on('POST', '/api/key', async function handleKey(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    const s = TRIAL ? target : await findSession(b.key);
    if (!s?.t || !KEYS[b.k]) return send(res, 400, { error: '不能按' });
    touchSchedule(b.key);
    if (typeof b.ask !== 'string' || !b.ask) { await tm(s.t, ['send-keys', '-t', s.t.pane, KEYS[b.k]]); return send(res, 200, { ok: true }); }
    // 帶了指紋（回答它在問的那一題）：同一個對話一次只處理一下，比過指紋才送
    const k = String(b.key), prev = KEYLOCK.get(k) || Promise.resolve();
    const job = prev.then(async () => {
      const last = ANSWERED.get(k);
      if (last && last.sig === b.ask && Date.now() - last.at < 4000) return { code: 409, error: '剛剛已經回答過這一題了，等畫面更新再按' };
      const now = askSig(await capture(s.t, 300));
      if (!now) return { code: 409, error: '它已經沒在問了' };
      if (now !== b.ask) return { code: 409, error: '它問的已經換成別的了，先看清楚再按' };
      await tm(s.t, ['send-keys', '-t', s.t.pane, KEYS[b.k]]);
      if (/^\d$/.test(b.k) || b.k === 'enter') ANSWERED.set(k, { sig: b.ask, at: Date.now() });
      return { code: 200 };
    });
    const tail = job.catch(() => {});
    KEYLOCK.set(k, tail);
    const r = await job.finally(() => { if (KEYLOCK.get(k) === tail) KEYLOCK.delete(k); });
    return r.code === 200 ? send(res, 200, { ok: true }) : send(res, r.code, { error: r.error, changed: true });
  });
}
