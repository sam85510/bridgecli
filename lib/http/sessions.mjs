export function registerSessions(on, {
  ACCOUNTS, ACCTS, CLOSING, LIVE, QDONE, SOCKET, TOO_OLD, TRIAL, TRIAL_NO, WAKING, body, chainOf, chainSegs, invalidateList, sleepRows,
  claudeResumeTargets, closeScheduledRun, closeTask, defaultAccount, directLocal, doneRows, findSession,
  forgetLive, fromDesktopFor, integrationArgv, jsonStr, killManaged, listSessions, newInflight,
  newTask, oldSessions, paste, pending, renameInto, qDone, queue, queuedIn, readSchedules, readTail, resumedCodex,
  resumedGemini, saveQueue, scheduledKey, send, sendToDesktop, sessionId, sleep, spawnTask,
  stopDesktopCopy, switchPreview, switchTask, tooOld, transcriptPath, trialBeforeExit, trialResume,
  checkedTarget, wakeSession
}) {
  async function resumeSource(key, source, sid) {
    let row = (await oldSessions(new Set())).find(x => x.key === key);


    // 對不到時直接用那個帳號找存檔（共用的也找得到），照存檔裡的資料夾接回；帳號照網頁送來的（＝原本開它的那個）
    if (!row && ACCTS[source] && ACCOUNTS[source]?.provider === 'claude') {
      const f = await transcriptPath(source, sid);
      let cwd = '';
      if (f) try { cwd = jsonStr(await readTail(f, 1024 * 1024), 'cwd', false) || ''; } catch { }
      if (!cwd) cwd = LIVE[key]?.cwd || '';
      if (f && cwd) row = { key: key, kind: 'claude', cwd };
    }
    return row;
  }

  function resumeQueue(key, sid, name) {

    for (const k of new Set([key, ...queue.keys()])) if (ACCOUNTS[k.split(':')[0]] && k.split(':')[1] === sid && (queue.get(k) || []).length) WAKING.set(k, { name, at: Date.now() });
  }

  on('POST', '/api/resume', async function handleResume(req, res, u) {
    const b = await body(req);
    await checkedTarget(b.key, 'closed');
    if (LIVE[b.key]?.sleep) { try { return send(res, 200, await wakeSession(b.key, '', String(b.acct || ''))); } catch (e) { return send(res, 400, { error: e.message }); } }
    const [source, sid] = String(b.key).split(':');
    if (!sessionId.test(sid || '')) return send(res, 400, { error: '對話代號不對' });
    const row = await resumeSource(b.key, source, sid);
    if (!row) return send(res, 400, { error: '清單過期了，重新整理再按一次' });
    const targets = row.kind === 'claude' ? await claudeResumeTargets(source, sid, row.cwd) : row.resumeAccounts;
    const acct = b.acct || targets[0];
    if (!targets.includes(acct)) return send(res, 400, { error: '這個帳號無法續接這份對話' });
    const kind = row.kind; // 看是哪一家（多帳號時代號前綴不只 X、G）
    const args = kind === 'gemini' ? ['--conversation=' + sid] : kind === 'codex' ? ['resume', sid] : ['-r', sid];
    const options = { cwd: row.cwd, args, label: '重開對話' };
    const result = TRIAL ? await trialResume(b.key, acct, '', options) : await newTask(acct, '', '', options);
    if (kind === 'gemini') resumedGemini.set(result.name, sid);
    if (kind === 'codex') resumedCodex.set(result.name, sid);
    resumeQueue(b.key, sid, result.name);
    return send(res, 200, result);
  });

  on('POST', '/api/rename', async function handleRename(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    const s = TRIAL ? target : await findSession(b.key);
    const nm = String(b.name || '').replace(/[\r\n]/g, ' ').trim().slice(0, 80);
    if (!s?.t || !nm) return send(res, 400, { error: '改不了' });
    if (s.codex || s.gemini) return send(res, 400, { error: (s.gemini ? 'Gemini' : 'Codex') + ' 對話沒有名字可以改' });
    const how = await renameInto(b.key, s, nm);
    if (how !== 'ok') return send(res, 400, { error: how === 'nested' ? '這是別的對話派出去的背景工作，不能改名' : how === 'draft' ? '終端機輸入框還有沒送出的字，先送出或清掉再改名' : how === 'left' ? '名字還沒送出去，請到 CLI 看一下輸入框' : '終端機現在不能打字，等一下再改名' });
    return send(res, 200, { ok: true });
  });

  on('POST', '/api/wake', async function handleWake(req, res, u) {

    const b = await body(req);
    await checkedTarget(b.key);
    try { return send(res, 200, await wakeSession(String(b.key || ''))); } catch (e) { return send(res, 400, { error: e.message }); }
  });

  const closingRooms = new Set();
  on('POST', '/api/close', async function handleClose(req, res) {
    const {key} = await body(req);
    const target = await checkedTarget(key);
    const keys = chainOf(key);
    let previous = [];
    if (keys.length > 1) {
      const rows = await listSessions();
      const live = new Set([...rows, ...sleepRows(rows)].map(x => x.key));
      // 其他分支仍在使用的共同前段不能關。只關本列收合的獨有前段。
      const shared = new Set();
      for (const k of live) if (!keys.includes(k)) for (const prev of chainOf(k)) shared.add(prev);
      previous = keys.slice(0,-1).filter(k => live.has(k) && !shared.has(k));
    }
    const group = [...previous,key];
    if (group.some(k => closingRooms.has(k))) return send(res,409,{error:'對話正在關閉中'});
    for (const k of group) { closingRooms.add(k); CLOSING.set(k,Date.now()); }
    try {
      const actions = await Promise.all(group.map(async k => {
        const checked = k === key ? target : await checkedTarget(k);
        if (LIVE[k]?.sleep && !WAKING.has(k)) return () => forgetLive(k);
        const s = TRIAL ? checked : await findSession(k);
        if (!s?.t) throw new Error('無法確認對話的終端機，請重新整理');
        if (s.schedule) {
          const r = readSchedules().active.find(x => scheduledKey(x) === k);
          if (!r || k !== key) throw new Error('請先確認排程狀態');
          return () => closeScheduledRun(r,s,false,true);
        }
        return () => closeTask(s,k);
      }));
      const current = actions.pop();
      const results = await Promise.allSettled(actions.map(fn => fn()));
      const failed = results.find(x => x.status === 'rejected');
      if (failed) throw failed.reason;
      await current();
      return send(res,200,{ok:true,closed:group});
    } catch (err) {
      return send(res,TRIAL && err.message === TRIAL_NO ? 403 : 400,{error:err.message});
    } finally {
      for (const k of group) { closingRooms.delete(k); CLOSING.delete(k); }
      invalidateList();
    }
  });

  on('POST', '/api/unqueue', async function handleUnqueue(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    // seen：「不確定有沒有送到」的那句，人已經核對過，不用再提醒
    if (b.seen === true) {
      const open = doneRows(b.id).filter(m => m.text);
      for (const m of open) delete m.text;
      if (open.length) saveQueue();
      return send(res, 200, { ok: true });
    }
    // pending：手機斷線時按的取消，可能比原本那句還早到。先記下這個編號取消了，晚到的那句就不會送
    const early = b.pending === true && typeof b.key === 'string' && /^[a-f0-9]{32}$/.test(String(b.id));
    const known = early && ACCOUNTS[b.key.split(':')[0]] && (LIVE[b.key] || (TRIAL ? target : await findSession(b.key))?.t);
    // 排隊的可能已經跟著對話搬到新編號，照這句自己的編號找
    const at = queuedIn(b.id), arr = queue.get(at) || [], i = arr.findIndex(m => m.id === b.id);
    if (i < 0 && early) {
      const done = doneRows(b.id)[0];
      if (done?.how === 'unqueued') return send(res, 200, { ok: true });
      if (!done && tooOld(b.since)) return send(res, 410, { error: TOO_OLD });
      if (!done && known) {
        qDone(b.key, b.id, 'unqueued');
        if (saveQueue()) return send(res, 200, { ok: true });
        QDONE.get(b.key)?.pop();
        return send(res, 503, { error: '取消暫時存不進去' });
      }
    }
    if (i < 0 && early && !doneRows(b.id).length) return send(res, 400, { error: '這個對話已經關了，沒收到過這句' });
    if (i < 0) return send(res, 400, { error: '已經送出去了，收不回來' });
    if (arr[i].sending) return send(res, 409, { error: '已經開始傳送，收不回來' });
    const [m] = arr.splice(i, 1);
    qDone(at, b.id, 'unqueued');
    if (!saveQueue()) {
      arr.splice(i, 0, m); QDONE.get(at)?.pop();
      return send(res, 500, { error: '收回失敗，這句還在排隊' });
    }
    return send(res, 200, { ok: true });
  });


  on('POST', '/api/reload', async function handleReload(req, res, u) {
    if (!directLocal(req)) return send(res, 404, { error: 'not found' });
    const b = await body(req);
    const target = await checkedTarget(b.key);
    const s = TRIAL ? target : await findSession(b.key);
    if (!s?.t || !ACCTS[s.acct] || !s.j?.cwd) return send(res, 400, { error: '這個對話不是交接網頁開的終端機' });
    const row = (await listSessions()).find(x => x.key === b.key);
    if (!row || row.status === 'busy' || row.status === 'wait') return send(res, 400, { error: '對話正在做事，等它做完再重開' });
    if (TRIAL) await trialBeforeExit(s);
    await paste(s.t, '/exit');
    await sleep(5000);
    await killManaged(s.t).catch(() => {});
    const options = { cwd: s.j.cwd, args: ['-r', s.sid], label: '重開載入設定' };
    return send(res, 200, TRIAL ? await trialResume(b.key, s.acct, '', options) : await newTask(s.acct, '', '', options));
  });

  on('POST', '/api/handoff', async function handleHandoff(req, res, u) {
    const b = await body(req);
    const s = await findSession(b.key, TRIAL);
    if (TRIAL && !s?.t) return send(res, 403, { error: TRIAL_NO });
    if (!s) return send(res, 400, { error: '找不到這個對話' });
    if (TRIAL && (b.to !== 'desktop' || s.t?.sock !== SOCKET)) return send(res, 403, { error: TRIAL_NO }); // 試用版不把桌面 App（正式）的對話接過來
    if (b.to === 'desktop') {
      try { return send(res, 200, await sendToDesktop(s)); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    if (s.t || s.j?.entrypoint !== 'claude-desktop' || !ACCTS[s.acct]) return send(res, 400, { error: '這個對話無法從桌面接過來' });
    const cwd = s.j.cwd, a = ACCOUNTS[b.to];
    const integration = fromDesktopFor(a);
    if (!integration) return send(res, 400, { error: '這個帳號無法從桌面接過來' });
    if (integration.resume) {
      if (!(await claudeResumeTargets(s.acct, s.sid, cwd)).includes(a.id)) return send(res, 400, { error: '這個帳號找不到對話存檔' });
      // 接過來前先把桌面 App 那份停掉，不然兩份同時開著同一個對話
      await stopDesktopCopy(s.sid);
      return send(res, 200, await newTask(a.id, '', '', { cwd, args: ['-r', s.sid], label: '在這裡續聊' }));
    }
    const argv = integrationArgv(integration.argv, { '{command}': a.cmd, '{title}': s.j.name || '', '{sid}': s.sid });
    if (!argv) return send(res, 400, { error: '找不到桌面接力工具' });
    return send(res, 200, await newTask(a.id, '', '', { cwd, argv, env: integration.env, label: '交給 ' + a.label }));
  });

  on('*', '/api/chain', async function handleChain(req, res, u) {
    return send(res, 200, { segs: await chainSegs(String(u.searchParams.get('key') || '')) });
  });

  on('*', '/api/switch/preview', async function handleSwitchPreview(req, res, u) {
    return send(res, 200, await switchPreview(u.searchParams.get('key'), String(u.searchParams.get('to') || '')));
  });

  on('POST', '/api/switch', async function handleSwitch(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key);
    return send(res, 200, await switchTask(b, target));
  });

  on('POST', '/api/spawn', async function handleSpawn(req, res, u) {
    const b = await body(req);
    const target = await checkedTarget(b.key, 'terminal');
    return send(res, 200, await spawnTask(b, target));
  });

  on('POST', '/api/new', async function handleNew(req, res, u) {
    const b = await body(req);
    const acct = String(b.acct || '') || defaultAccount(), section = String(b.section || '');
    // 連按防重複：同帳號、同資料夾、同一句，還在開或剛開完 10 秒內再送，回同一個結果，不再開第二個


    const text = String(b.text || '').trim();
    for (const [k, j] of newInflight) if (j.done && Date.now() - j.done > 60e3) newInflight.delete(k); // 字放進代號後會越積越多，舊的清掉
    const dupKey = acct + '\n' + section + '\n' + text, prev = newInflight.get(dupKey);
    const prevFailed = prev?.r?.name && /開不起來|沒好|失敗/.test(pending.get(prev.r.name)?.state || '');
    if (prev && !prevFailed && (!prev.done || Date.now() - prev.done < 10000)) return send(res, 200, { ...(await prev.p), dup: true });
    const job = { p: newTask(acct, section, text), done: 0, r: null };
    newInflight.set(dupKey, job);
    job.p.then(r => { job.r = r; job.done = Date.now(); }, () => { if (newInflight.get(dupKey) === job) newInflight.delete(dupKey); });
    return send(res, 200, await job.p);
  });
}
