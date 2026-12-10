#!/usr/bin/env node
// Claude Code status line for BridgeCLI: saves your plan usage (5-hour / weekly %) so the phone page can show it.
// settings.json:  "statusLine": { "type": "command", "command": "/path/to/BridgeCLI/bin/bridgecli-statusline" }
// Already have a status line? Keep it and chain it:  bridgecli-statusline -- <your old command>
// 把 Claude Code 狀態列收到的額度存起來，手機頁的用量條就有數字。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const input = Buffer.concat(chunks).toString('utf8');
let d = {}; try { d = JSON.parse(input); } catch { }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let cfg = {}; try { cfg = JSON.parse(fs.readFileSync(process.env.BRIDGE_CONFIG || path.join(root, 'config.json'), 'utf8')); } catch { }
const home = os.homedir();
const local = v => !v ? null : v === '~' ? home : v.startsWith('~/') ? path.join(home, v.slice(2)) : path.resolve(root, v);
const dataDir = local(cfg.dataDir || '~/.bridgecli');
let dir = process.env.CLAUDE_CONFIG_DIR ? path.resolve(process.env.CLAUDE_CONFIG_DIR) : path.join(home, '.claude');
try { dir = fs.realpathSync(dir); } catch { }
const key = crypto.createHash('sha1').update(dir).digest('hex').slice(0, 12);

const rl = d.rate_limits || {};
const limits = [['five_hour', rl.five_hour], ['seven_day', rl.seven_day]].filter(([, w]) => w && typeof w.used_percentage === 'number')
  .map(([kind, w]) => ({ kind, percentUsed: w.used_percentage, resetsAt: w.resets_at ? new Date(w.resets_at * 1000).toISOString() : null }));
if (limits.length) {
  try {
    const out = path.join(dataDir, 'usage');
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    const file = path.join(out, `claude-${key}.json`), tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ at: new Date().toISOString(), limits }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch { }
}

const sep = process.argv.indexOf('--');
if (sep >= 0 && process.argv[sep + 1]) {
  const r = spawnSync(process.argv[sep + 1], process.argv.slice(sep + 2), { input, encoding: 'utf8', shell: process.argv.length === sep + 2 });
  process.stdout.write(r.stdout || '');
} else {
  const pct = k => limits.find(l => l.kind === k)?.percentUsed;
  const parts = [d.model?.display_name, pct('five_hour') != null && `5h ${Math.round(pct('five_hour'))}%`, pct('seven_day') != null && `7d ${Math.round(pct('seven_day'))}%`].filter(Boolean);
  process.stdout.write(parts.join(' · '));
}
