export function registerAccounts(on, {
  ACCOUNTS, ACCTS, CFG, GEM_USAGE, HOME, KEYS, LOGIN_PREFIX, OFFICIAL_CMDS, TRIAL, TRIAL_NO,
  addAccount, addKinds, agyUsage, available, body, canAddAccount, canLaunch, canUnlink, capture,
  chromeProfileName, cliStatus, defaultAccount, defaultClaude, directLocal, drafts, loginPanes,
  loginStart, loginT, mainClaude, mainSetId, myCmds, newTask, ofKind, paste, prefs, readSchedules,
  roleInstalled, runUnify, selfEdit, send, setNoAsk, setPref, setupQuestion, sharedCfg, sharedOn,
  sharedReady, syncSharedChrome, tm, toolsOf, unifyView, unlinkAccount, unlinkPlan, unsentAfterUnlink,
  visiblePane, withCfgLock
}) {
  on('POST', '/api/main', async function handleMain(req, res, u) {

    const id = String((await body(req)).id || '');
    if (id && !(Object.hasOwn(ACCOUNTS, id) && canLaunch(ACCOUNTS[id]))) return send(res, 400, { error: '這個帳號現在不能開對話，不能當主帳號' });
    setPref('mainAccountId', id || null);
    return send(res, 200, { mainAccountId: defaultAccount() || null, mainSet: !!mainSetId() });
  });

  on('*', '/api/cmds', async function handleCmds(req, res, u) {
    const kind = ['claude', 'codex', 'gemini'].includes(u.searchParams.get('kind')) ? u.searchParams.get('kind') : 'claude';
    return send(res, 200, { official: OFFICIAL_CMDS[kind], mine: kind === 'claude' ? await myCmds(u.searchParams.get('acct') || defaultClaude() || Object.keys(ACCTS)[0]) : [] });
  });

  on('*', '/api/clis', async function handleClis(req, res, u) {
    const kinds = addKinds();
    // 第二個以後的 Gemini：登入狀態要跑 agy usage 才知道，這裡等它（有快取；剛按完登入的會重看）
    await Promise.all(ofKind('gemini').filter(a => a.extra && available(a)).map(a => agyUsage(a).catch(() => {}))); return send(res, 200, { list: await cliStatus(), unsent:unsentAfterUnlink().length, role: { installed: roleInstalled(), asked: prefs().roleAsk || '' }, add: kinds.length ? { main: canAddAccount() ? mainClaude().label : '', kinds } : null });
  });

  on('*', '/api/clis/unsent', async function handleClisUnsent(req, res, u) {
    return send(res,200,{items:unsentAfterUnlink()});
  });

  on('POST', ['/api/clis/unlink', '/api/clis/unlink-preview'], async function handleClisUnlink(req, res, u) {
    try {
      const b = await body(req);
      if (u.pathname.endsWith('-preview') || b.preview) {
        const a = ACCOUNTS[b.id] || drafts[b.id];
        if (!canUnlink(a) || a.label !== b.label) throw new Error('帳號設定已變動');
        return send(res,200,{details:drafts[b.id]?[]:unlinkPlan(a,readSchedules()).details});
      }
      return send(res, 200, await withCfgLock(()=>unlinkAccount(b)));
    }
    catch (e) { return send(res, 400, { error: e.message }); }
  });

  on('POST', '/api/clis/add', async function handleClisAdd(req, res, u) {
    try { return send(res, 200, addAccount(await body(req))); } catch (e) { return send(res, 400, { error: e.message }); }
  });

  on('POST', '/api/self', async function handleSelf(req, res, u) {
    try { return send(res, 200, await selfEdit(await body(req))); } catch (e) { return send(res, TRIAL && e.message === TRIAL_NO ? 403 : 400, { error: e.message }); }
  });

  on('POST', '/api/role', async function handleRole(req, res, u) {
    const b = await body(req);
    if (!CFG.role?.repository) return send(res, 404, { error: '未啟用角色機整合' });
    if (b.op === 'skip') { setPref('roleAsk', 'no'); return send(res, 200, { ok: true }); }
    const who = String(b.name || '').replace(/[\r\n"]/g, ' ').trim().slice(0, 20) || '老闆';
    const prompt = `幫我裝角色機，叫我${who}。\n安裝包在 ${CFG.role.repository} ，照 README「給 Claude 的安裝步驟」做；zip 下載網址 ${CFG.role.repository}/archive/refs/heads/main.zip（用 curl 下載到暫存資料夾，再照步驟用 ditto 解壓）。\n先用白話講會改什麼，我說好才裝。\n這台電腦是用 BridgeCLI 網頁在用 Claude，沒有開桌面 App：選裝的「主線符號」請裝；要改視窗標題時跑 \`bridgecli 標題 "<名稱>"\`，要把視窗放進分區時跑 \`bridgecli 分區 "<分區名>"\`，這兩個指令已經裝好了。`;
    const acct = ACCTS[b.acct] ? b.acct : defaultClaude();
    if (!canLaunch(ACCTS[acct])) return send(res, 400, { error: '請先設定可啟動的 Claude 帳號' });
    try {
      const result = await newTask(acct, '', prompt, { cwd: HOME, label: '裝角色機' });
      setPref('roleAsk', 'yes');
      return send(res, 200, result);
    } catch (err) { return send(res, 400, { error: err.message }); }
  });

  // 每個登入步驟各自限制方法，共用同一種錯誤回應。
  function login(method, path, handle) {
    on(method, path, async (req, res, u) => {
      try { return await handle(req, res, u); }
      catch (e) { return send(res, 400, { error: e.message }); }
    });
  }

  login('POST', '/api/clilogin', async (req, res, u) => {
    return send(res, 200, await loginStart((await body(req)).id, directLocal(req)));
  });

  login('*', '/api/clilogin/screen', async (req, res, u) => {
    const t = loginT(u.searchParams.get('name'));
    if (t.phase) {
      const text = t.pane ? await visiblePane(t.pane).catch(()=> '') : '';
      return send(res,200,{alive:true,phase:t.phase,text,problem:t.problem,question:t.question,gem:!!t.a.ghome});
    }
    try { await tm(t, ['has-session', '-t', t.sessionId]); }
    catch { loginPanes.delete(u.searchParams.get('name')); return send(res, 200, { text: '', alive: false }); }
    return send(res, 200, { text: await capture(t, 45), alive: true });
  });

  login('POST', '/api/clilogin/key', async (req, res, u) => {
    const b = await body(req), job = loginT(b.name), t = job.phase ? job.pane : job;
    if (!t || (job.phase && b.phase !== job.phase)) throw new Error('畫面已切換，請再看一次');
    if (job.phase === 'chat' && b.text && setupQuestion(await visiblePane(t)) !== '登入') throw new Error('現在不需要驗證碼');
    if (typeof b.text === 'string' && b.text) await paste(t, b.text.slice(0, 4000));
    else if (KEYS[b.k]) await tm(t, ['send-keys', '-t', t.pane, KEYS[b.k]]);
    return send(res, 200, { ok: true });
  });

  login('POST', '/api/clilogin/end', async (req, res, u) => {
    const { name } = await body(req);
    const t = loginT(name);
    if (t.phase) { clearTimeout(t.timeout); await t.close(); return send(res,200,{ok:true}); }
    await tm(t, ['kill-session', '-t', t.sessionId]).catch(() => {});
    loginPanes.delete(name);
    for (const id of GEM_USAGE.keys()) if (String(name).startsWith(LOGIN_PREFIX + id + '-')) GEM_USAGE.delete(id); // 登完重看登入狀態
    return send(res, 200, { ok: true });
  });

  on('*', '/api/unify', async function handleUnify(req, res, u) {

    if (req.method === 'POST') {
      if (!directLocal(req)) return send(res, 403, { error: '這一步只能在電腦上按（會改各家的設定檔）' });
      const b = await body(req);
      if (b.confirm !== true) return send(res, 400, { error: '要帶 confirm: true' });
      const r = await runUnify();
      return send(res, r.ok ? 200 : 500, { ...r, view: unifyView() });
    }
    return send(res, 200, unifyView());
  });

  on('*', '/api/shared', async function handleShared(req, res, u) {
    if (req.method === 'POST') {
      const b = await body(req), a = ACCOUNTS[String(b.id || '')];
      if (b.id && !a) return send(res, 400, { error: '找不到這個帳號' });
      if (a) { const off = new Set(prefs().sharedChromeOff || []); if (b.on) off.delete(a.id); else off.add(a.id); setPref('sharedChromeOff', [...off]); }
      if (typeof b.noAsk === 'boolean') { const r = setNoAsk(b.noAsk); if (!r.ok) return send(res, 400, { error: r.error }); }
      await syncSharedChrome();
    }
    const sc = sharedCfg();
    return send(res, 200, { enabled: !!sc.enabled, profile: chromeProfileName(sc.profile), ready: sharedReady(), token: !!sc.token, noAsk: !!sc.token, fixedToken: sc.fixedToken,
      list: Object.values(ACCOUNTS).filter(available).map(a => ({ id: a.id, label: a.label, kind: a.provider, on: sharedOn(a), tools: toolsOf(a).map(t => t.name) })) });
  });
}
