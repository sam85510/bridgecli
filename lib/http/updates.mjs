import fs from 'node:fs';
import path from 'node:path';
import { CFG, DATA, DIR, localPath, readJSON, run } from '../core/runtime.mjs';
import { prefs, setPref, roleInstalled } from '../providers/workspace.mjs';
import { notifyManager } from '../core/sessions.mjs';

// 用 git 裝的：比對本機 HEAD；不是 git（下載 zip）：第一次看到的版本當基準，按「更新好了」再換基準
const UPD_F = path.join(DATA, 'updates.json');
let UPD = { at: 0, list: [] };
function updOn() { const p = prefs().updateCheck; return p === undefined ? CFG.updates?.check !== false : !!p; }
function ghRepo(url) { const m = String(url || '').match(/github\.com[/:]([^/]+)\/([^/.#?]+)/); return m ? m[1] + '/' + m[2] : ''; }
async function gitHead(dir) {
  try { return (await run('git', ['-C', dir, 'rev-parse', 'HEAD'], { timeout: 5000 })).stdout.trim(); } catch { return ''; }
}
async function gitHas(dir, sha, head) {
  try { await run('git', ['-C', dir, 'merge-base', '--is-ancestor', sha, head], { timeout: 5000 }); return true; } catch { return false; }
}
function updTargets() {
  const t = [];
  const bridge = ghRepo(CFG.updates?.repository);
  if (bridge) t.push({ id: 'bridge', label: 'BridgeCLI', repo: bridge, dir: DIR,
    how: dir => `在終端機跑 git -C "${dir}" pull，再重開 BridgeCLI。` });
  const role = ghRepo(CFG.role?.repository);
  if (role && roleInstalled()) t.push({ id: 'role', label: '角色機', repo: role, dir: localPath(CFG.role.starterDir || '~/角色機入門包'),
    how: () => '在任一個 Claude 對話打「幫我更新角色機」，它會照入門包的說明更新。' });
  return t;
}
async function checkUpdates(force) {
  if (!updOn()) { UPD = { at: Date.now(), list: [] }; return UPD; }
  const every = Math.max(1, Number(CFG.updates?.intervalHours) || 12) * 3600e3;
  if (!force && Date.now() - UPD.at < every) return UPD;
  const seen = readJSON(UPD_F), list = [];
  for (const x of updTargets()) {
    try {
      const r = await fetch(`https://api.github.com/repos/${x.repo}/commits/HEAD`, { headers: { 'user-agent': 'BridgeCLI', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      const j = await r.json(), sha = j.sha, when = j.commit?.committer?.date || '';
      if (!sha) continue;
      const head = fs.existsSync(path.join(x.dir, '.git')) ? await gitHead(x.dir) : '';
      let behind;
      if (head) behind = head !== sha && !(await gitHas(x.dir, sha, head));
      else { if (!seen[x.id]) { seen[x.id] = sha; fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(UPD_F, JSON.stringify(seen, null, 1)); } behind = seen[x.id] !== sha; }
      if (!behind) continue;
      const item = { id: x.id, label: x.label, sha: sha.slice(0, 7), when, msg: String(j.commit?.message || '').split('\n')[0].slice(0, 120), how: x.how(x.dir), git: !!head };
      list.push(item);
      notifyManager('upd:' + x.id + ':' + sha, `${x.label} 在 GitHub 有新版（${item.when.slice(0, 10)}：${item.msg}）。${item.how}`);
    } catch { }
  }
  UPD = { at: Date.now(), list };
  return UPD;
}
function updSeen(id) {
  const x = UPD.list.find(i => i.id === id); if (!x) return;
  const seen = readJSON(UPD_F);
  fetch(`https://api.github.com/repos/${updTargets().find(t => t.id === id)?.repo}/commits/HEAD`, { headers: { 'user-agent': 'BridgeCLI' }, signal: AbortSignal.timeout(8000) })
    .then(r => r.json()).then(j => { if (j.sha) { seen[id] = j.sha; fs.writeFileSync(UPD_F, JSON.stringify(seen, null, 1)); } }).catch(() => {});
  UPD.list = UPD.list.filter(i => i.id !== id);
}

export function registerUpdates(on, body, send) {
  on('*', '/api/updates', async (req, res) => {
    if (req.method === 'POST') {
      const b = await body(req);
      if (b.op === 'toggle') setPref('updateCheck', !!b.on);
      if (b.op === 'seen') updSeen(String(b.id || ''));
      if (b.op === 'toggle' || b.op === 'check') await checkUpdates(true);
    } else checkUpdates(false).catch(() => {});
    return send(res, 200, { on: updOn(), list: UPD.list, at: UPD.at });
  });
}
