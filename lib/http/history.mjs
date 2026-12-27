import fsp from 'node:fs/promises';
import path from 'node:path';

export function registerHistory(on, {
  ACCOUNTS, BOOT, CHAINS, CLOSING, HOME, PINF, SYSNOW, TICKETS, TICKET_BUILTIN, TRIAL, accessible,
  body, currentAlerts, dedupeClaude, defaultWorkspace, findSession, foldedInto, integrationArgv,
  linkPinSet, linkPinsFor, linksOf, listShared, localPath, msgPinSet, msgPinsOf,
  newTask, noteEvents, noteListTime, notesRecent, oldSessions, originalKey, parse, parseCodex,
  parseGemini, pendWhat, pending, restartNotice, secOrder, send, sleepRows, ticketAccounts, ticketDir,
  ticketPrompt, transcriptPath, trialMarkOwn, trialRows, usableDir, validKey, webPins, writeJSONAtomic
}) {
  on('*', '/api/list', async function handleList(req, res, u) {
    const listT0 = performance.now();
    const list = await listShared();
    noteListTime(performance.now() - listT0, list);
    for (const [k, at] of CLOSING) if (Date.now() - at > 90e3 || !list.some(x => x.key === k)) CLOSING.delete(k);
    for (const x of list) if (CLOSING.has(x.key)) x.status = 'closing';
    const pend = [...pending.entries()].filter(([, v]) => v.ask || v.review || Date.now() - v.at < 10 * 60e3).map(([name, v]) => ({ name, what: pendWhat.get(name) || '', ...v }));
    noteEvents(list);
    list.push(...sleepRows(list));
    if (TRIAL) { await trialRows(list); trialMarkOwn(list); } // 試用版：網頁把正式對話的「接過來」「接回」做成灰的

    const fold = foldedInto(list.map(x => x.key));
    const folded = list.filter(x => fold.has(x.key)).map(x => ({ ...x, foldedInto: fold.get(x.key) }));
    const shown = list.filter(x => !fold.has(x.key) && !x.switchPending);
    const byKey = new Map(list.map(x => [x.key,x]));
    let pins;
    for (const row of shown) {
      // The oldest segment is the stable room id, including after a restart.
      const keys = [row.key], seen = new Set(keys);
      let key = row.key;
      while (CHAINS.links[key]?.prev && !seen.has(CHAINS.links[key].prev)) {
        key = CHAINS.links[key].prev;
        keys.push(key); seen.add(key);
      }
      row.room = key;
      if (keys.length === 1) continue;
      row.roomKeys = keys;
      const source = byKey.get(key);
      if (source) {
        if (source.section && !row.section) row.section = source.section;
        if (!pins) { try { pins = webPins(); } catch { pins = {}; } }
        if (source.pinned && !(row.key in pins)) row.pinned = true;
      }
    }
    for (const item of pend) {
      const job = CHAINS.pending[item.name];
      if (!job) continue;
      item.switchFrom = job.prev;
      if (item.state === '好了') { item.state = '正在確認交接'; delete item.key; }
    }
    return send(res, 200, { list: shown, folded, pending: pend, notes: notesRecent(), lpins: linkPinsFor(''), now: Date.now(), order: await secOrder(), perfAlerts: currentAlerts(), boot: BOOT, restart: restartNotice(), sys: SYSNOW.get() });
  });

  on('*', '/api/old', async function handleOld(req, res, u) {
    const ls = await listShared();
    const dedupe = dedupeClaude();
    const live = new Set(ls.map(x => {
      const key = x[originalKey] || x.key;
      return dedupe && x.kind === 'claude' ? key.split(':')[1] : key;
    }));

    const sleep = sleepRows(ls).map(x => ({ key: x.key, acct: x.acct, kind: x.kind, title: x.title, section: x.section, mtime: x.mtime, last: x.last, why: x.sleep.why, waking: x.sleep.waking, entry: 'cli', resumeAccounts: [x.acct] }));
    for (const x of sleep) { live.add(x.key); live.add(x.key.split(':')[1]); }

    const old = await oldSessions(live,dedupe);
    const fold = foldedInto([...ls.map(x => x.key), ...sleep.map(x => x.key), ...old.map(x => x.key)]);
    const keep = old.filter(x => !fold.has(x.key)).map(x => CHAINS.links[x.key]?.title ? { ...x, title: CHAINS.links[x.key].title, prev: CHAINS.links[x.key].prev } : x);
    if (TRIAL) await trialRows([...keep, ...sleep]);
    return send(res, 200, { list: keep, sleep: sleep.filter(x => !fold.has(x.key)) });
  });

  on('*', '/api/tickets', async function handleTickets(req, res, u) {
    const dir = ticketDir();
    if (!dir) return send(res, 404, { error: '未啟用交接單' });
    const names = (await fsp.readdir(dir).catch(() => [])).filter(n => n.endsWith('.md.json')).sort().reverse().slice(0, 30);
    const list = [];
    for (const n of names) {
      const f = path.join(dir, n.slice(0, -5));
      let meta = {}, head = '', state = '';
      try { meta = JSON.parse(await fsp.readFile(f + '.json', 'utf8')); } catch {}
      try { head = (await fsp.readFile(f, 'utf8')).replace(/\s+/g, ' ').slice(0, 140); } catch {}
      try { state = (await fsp.readFile(f + (TICKETS.stateSuffix || '.state'), 'utf8')).trim().slice(0, 80); } catch {}
      const done = accessible(f + (TICKETS.resultSuffix || '.result.md'));
      // 按過「確定」開去聊了、還沒寫結論 → 接手中（不再排在「還沒聊」）
      let taken = null;
      if (!done) try { taken = JSON.parse(await fsp.readFile(f + (TICKETS.takenSuffix || '.taken'), 'utf8')); } catch {}
      const mtime = (await fsp.stat(f + '.json').catch(() => null))?.mtimeMs || 0;
      const id = n.slice(0, -8);
      list.push({ id, topic: meta[TICKETS.topicField || 'topic'] || id, from: meta[TICKETS.fromField || 'from'] || '', head, done, state, mtime, taken: taken ? { who: ACCOUNTS[taken.acct]?.label || taken.acct || '', at: taken.at || 0 } : null });
    }
    return send(res, 200, { list });
  });

  on('POST', '/api/ticket', async function handleTicket(req, res, u) {
    const dir = ticketDir();
    if (!dir) return send(res, 404, { error: '未啟用交接單' });
    const b = await body(req);
    const id = String(b.id || '');
    if (!id || id.length > 200 || /[/\\\r\n\0]/.test(id)) return send(res, 400, { error: '單子代號不對' });
    const file = path.join(dir, id + '.md');
    let meta;
    try { meta = JSON.parse(await fsp.readFile(file + '.json', 'utf8')); }
    catch { return send(res, 400, { error: '找不到這張交接單' }); }
    const ids = ticketAccounts();
    const who = b.acct || (ids.includes(TICKETS.defaultAccountId) ? TICKETS.defaultAccountId : ids[0]);
    if (!ids.includes(who)) return send(res, 400, { error: '這個帳號無法接單' });
    const argv = TICKET_BUILTIN ? null : integrationArgv(TICKETS.launchArgv, { '{command}': ACCOUNTS[who].cmd, '{id}': id, '{file}': file });
    if (!argv && !TICKET_BUILTIN) return send(res, 400, { error: '找不到接單工具' });
    // 家目錄 Claude 每次都要重按「信任這個資料夾」（只算這一次），開了會卡住 → 改用交接單預設資料夾
    const cwd = [localPath(meta[TICKETS.cwdField || 'cwd']), localPath(TICKETS.cwd), defaultWorkspace()?.path].find(d => usableDir(d) && path.resolve(d) !== path.resolve(HOME));
    const r = TICKET_BUILTIN ? await newTask(who, '', ticketPrompt(file), { cwd, label: '接交接單' }) : await newTask(who, '', '', { cwd, argv, label: '接交接單' });
    await fsp.writeFile(file + (TICKETS.takenSuffix || '.taken'), JSON.stringify({ acct: who, at: Date.now() })).catch(() => {});
    return send(res, 200, r);
  });

  on('*', '/api/links', async function handleLinks(req, res, u) {

    const key = u.searchParams.get('key') || '';
    if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
    const s = await findSession(key);
    if (!s) return send(res, 400, { error: '對話代號不對' });
    const file = (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd);
    let links = [];
    if (file) {
      try { const map = await linksOf(file, s.codex ? parseCodex : s.gemini ? parseGemini : parse); links = [...map.values()].sort((a, b) => b.last - a.last).slice(0, 100); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    return send(res, 200, { links, pins: linkPinsFor(key) });
  });

  on('*', '/api/linkpins', async function handleLinkpins(req, res, u) {

    if (req.method === 'POST') {
      const b = await body(req);
      try { return send(res, 200, { ok: true, pins: linkPinSet(b) }); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    const key = u.searchParams.get('key') || '';
    if (key && !validKey(key)) return send(res, 400, { error: '對話代號不對' });
    return send(res, 200, { pins: linkPinsFor(key) });
  });

  on('*', '/api/msgpins', async function handleMsgpins(req, res, u) {

    if (req.method === 'POST') {
      const b = await body(req), key = String(b.key || '');
      if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
      try { return send(res, 200, { ok: true, pins: msgPinSet(key, b) }); } catch (e) { return send(res, 400, { error: e.message }); }
    }
    const key = u.searchParams.get('key') || '';
    if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
    return send(res, 200, { pins: msgPinsOf(key) });
  });

  on('POST', '/api/pin', async function handlePin(req, res, u) {
    // 置頂：存 data/pins.json（只改網頁，不動桌面 App 的設定檔）
    const b = await body(req); const key = String(b.key || '');
    if (!validKey(key)) return send(res, 400, { error: '對話代號不對' });
    let pn; try { pn = webPins(); } catch { return send(res, 500, { error: '置頂紀錄檔壞了，先不動它' }); }
    pn[key] = !!b.on;
    writeJSONAtomic(PINF, pn, { indent: 1 });
    return send(res, 200, { ok: true, pinned: !!b.on });
  });
}
