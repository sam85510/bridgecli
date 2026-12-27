import fsp from 'node:fs/promises';
import { hasDraft, waitingNow } from '../chat-input.mjs';
import { queueView } from '../chat-outbox.mjs';

export function registerMessages(on, {
  ACCOUNTS, BUSY_RE, CHAINS, GEM_BUSY, LIVE, QDONE, b_key, boxScreen, capture, changedFiles,
  claudeResumeTargets, codexScreenErr, findSession, fromDesktopFor, gQuota, hasTalks, isSwitchPrompt,
  lastSettings, listFile, listedTranscript, modeOf, modelLabel, msgPinsOf, promptSuggestion, queue,
  readerFor, saveQueue, scheduledWait, send, tm, transcriptPath, usableDir, withResumeNotes
}) {
  async function preview(req, res, u) {
    const key = b_key(u), row = listedTranscript(key);
    if (!row) return send(res, 200, { items: [] });
    const rd = readerFor(row.kind === 'codex', row.kind === 'gemini');
    const all = await rd(row[listFile], (row.kind === 'claude' ? 900 : 3000) * 1024).catch(() => []);
    const items = withResumeNotes(key, all.slice(-150).map(({mid,...m}) =>
      isSwitchPrompt(m, CHAINS.links[key]) ? {r:'me',t:'',ts:m.ts,sw:1} : m));
    return send(res, 200, { items });
  }

  const waiting = (s, text) => s.schedule ? scheduledWait(text) : waitingNow(text);
  const screenError = (t, quota = false) => ({
    r: 'ai', t, ts: new Date().toISOString(), err: quota || /額度/.test(t) ? 'quota' : 'error'
  });

  // 剛開好的終端機可能還沒有存檔，先傳回需要回答的問題或錯誤。
  async function initialScreen(s) {
    const text = await capture(s.t, 18);
    const error = s.codex && !BUSY_RE.test(text) ? codexScreenErr(await capture(s.t, 40)) : '';
    return { items: error ? [screenError(error)] : [], alive: true, canType: true,
      wait: waiting(s, text), status: 'idle', mode: modeOf(text), title: '' };
  }

  // 含截圖的紀錄可能只剩一兩句，逐次擴大讀取範圍，最多 48 MB。
  async function readConversation(s, file, key) {
    const read = readerFor(s.codex, s.gemini);
    const max = 48 * 1024 * 1024;
    let bytes = (s.codex || s.gemini ? 3000 : 900) * 1024;
    let all = await read(file, bytes);
    const { size } = await fsp.stat(file);
    while (bytes < size && bytes < max && !hasTalks(all, 60)) {
      bytes = Math.min(bytes * 4, max);
      all = await read(file, bytes);
    }
    const files = s.codex ? [...(all.files || [])].slice(-50) : s.gemini ? [] : await changedFiles(file);
    const link = CHAINS.links[key];
    const items = withResumeNotes(key, all.slice(-150).map(({ mid, ...m }) =>
      link && isSwitchPrompt(m, link) ? { ...m, sw: 1 } : m));
    return { items, files, prev: link?.prev || '' };
  }

  async function appendScreenError(s, items) {
    if (!s.t || items.at(-1)?.r !== 'me' || (!s.gemini && !s.codex)) return;
    const text = await capture(s.t, 40);
    if (s.gemini) {
      const warning = gQuota(text);
      if (warning) items.push(screenError('⚠ ' + warning, true));
    } else if (!BUSY_RE.test(text)) {
      const error = codexScreenErr(text);
      if (error) items.push(screenError(error));
    }
  }

  function statusOf(s, text) {
    if (!s.gemini && !s.codex) return s.j?.status || 'gone';
    if (!s.t) return 'gone';
    return (s.gemini ? GEM_BUSY : BUSY_RE).test(text) ? 'busy' : 'idle';
  }

  async function suggestion(s, key, status, wait, text) {
    if (!s.t || s.codex || s.gemini || status === 'busy' || wait || BUSY_RE.test(text) || queue.get(key)?.length) return '';
    try { return promptSuggestion((await tm(s.t, ['capture-pane', '-p', '-e', '-t', s.t.pane])).stdout); }
    catch { return ''; }
  }

  async function desktopTargets(s) {
    if (s.t || s.j?.entrypoint !== 'claude-desktop' || !usableDir(s.j.cwd)) return [];
    const targets = Object.values(ACCOUNTS).filter(a => fromDesktopFor(a));
    const resume = targets.some(a => a.provider === 'claude') ? await claudeResumeTargets(s.acct, s.sid, s.j.cwd) : [];
    return targets.filter(a => a.provider !== 'claude' || resume.includes(a.id)).map(a => a.id);
  }

  async function liveState(s, key) {
    const text = s.t ? await capture(s.t, s.schedule ? 18 : 14) : '';
    const wait = !!s.t && waiting(s, text);
    const status = statusOf(s, text);
    const suggest = await suggestion(s, key, status, wait, text);
    const sleeping = !s.t && LIVE[key]?.sleep;
    // 有話在排隊時才看：輸入框裡有別人打到一半的字，要講出來，不然只看到一直在等
    const draft = !!s.t && !wait && !!queue.get(key)?.length && hasDraft(await boxScreen(s.t).catch(() => ''));
    return { wait, ...(draft ? { draft } : {}), suggest, status: sleeping ? 'sleep' : status, mode: s.t ? modeOf(text) : '',
      alive: !!s.j || !!(s.schedule && s.t), canType: !!s.t || !!sleeping };
  }

  on('*', '/api/msgs', async function handleMsgs(req, res, u) {
    if (u.searchParams.get('preview') === '1') return preview(req, res, u);
    const key = b_key(u), s = await findSession(key);
    if (!s) return send(res, 400, { error: '對話代號不對' });
    const file = (s.codex || s.gemini) ? s.file : await transcriptPath(s.acct, s.sid, s.j?.cwd);
    const delivery = items => {
      const done = QDONE.get(key) || [], waiting = () => done.filter(m => m.text).length, before = waiting();
      const view = queueView(queue.get(key) || [], done, items);
      if (waiting() < before) saveQueue(); // 核對到了：原文不用再留
      if (u.searchParams.get('doubt') === '1') return view;
      // 舊網頁不認得「不確定」：說 sent 它會寫「已送出」，說別的又會把字放回輸入框害人重送。所以當成收回，另外在對話裡寫一行
      const doubt = view.receipts.filter(m => m.uncertain);
      if (!doubt.length) return view;
      return { ...view, qdone: view.qdone.map(m => m.uncertain ? { ...m, how: 'unqueued' } : m),
        items: [...items, ...doubt.map(m => ({ r: 'note', ts: new Date(m.at).toISOString(), t: `「${m.text.replace(/\s+/g, ' ').slice(0, 40)}」不確定有沒有送到。請按上面 CLI 核對，先不要重送` }))] };
    };
    if (!file && s.t) { const first = await initialScreen(s); return send(res, 200, { ...first, ...delivery(first.items) }); }
    if (!file) return send(res, 404, { error: '找不到對話存檔' });
    const history = await readConversation(s, file, key);
    await appendScreenError(s, history.items);
    const state = await liveState(s, key);
    const handoffTargets = await desktopTargets(s);
    const defaults = { model: '', effort: '' };
    const { model, effort } = (s.codex || s.gemini) ? defaults : await lastSettings(file).catch(() => defaults);
    return send(res, 200, {
      ...history, ...state, handoffTargets, model, modelName: modelLabel(model), effort,
      ...delivery(history.items),
      pins: msgPinsOf(key), title: s.schedule ? '' : s.j?.name || ''
    });
  });
}
