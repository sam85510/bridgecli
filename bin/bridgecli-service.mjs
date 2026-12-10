#!/usr/bin/env node
// Start BridgeCLI automatically when you log in.
//   node bin/bridgecli-service.mjs install     macOS: LaunchAgent · Linux: systemd --user
//   node bin/bridgecli-service.mjs uninstall
//   node bin/bridgecli-service.mjs status
//   add --print to show the file without writing anything
// 開機（登入）自動開 BridgeCLI：一個指令裝好、一個指令拿掉。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = path.join(root, 'server.mjs');
const home = process.env.BRIDGECLI_SERVICE_HOME || os.homedir();
const [cmd = 'status', ...flags] = process.argv.slice(2);
const dry = flags.includes('--print');
// Homebrew 的 Cellar 路徑升級後會變，改用不會變的那個連結
const node = /\/Cellar\//.test(process.execPath) ? ['/opt/homebrew/bin/node', '/usr/local/bin/node'].find(f => fs.existsSync(f)) || process.execPath : process.execPath;
const label = 'com.bridgecli.server';
const mac = process.platform === 'darwin';
const logDir = path.join(home, '.bridgecli');
const envPath = [path.dirname(node), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', path.join(home, '.local', 'bin')]
  .filter((x, i, a) => a.indexOf(x) === i).join(':');
const passEnv = ['BRIDGE_CONFIG', 'BRIDGE_PASSWORD'].filter(k => process.env[k]);
const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const run = (c, a) => spawnSync(c, a, { encoding: 'utf8' });

if (!['install', 'uninstall', 'status'].includes(cmd)) {
  console.error('usage: bridgecli-service.mjs install|uninstall|status [--print]');
  process.exit(2);
}
if (!mac && process.platform !== 'linux') { console.error('Only macOS and Linux are supported.'); process.exit(1); }

const file = mac ? path.join(home, 'Library', 'LaunchAgents', `${label}.plist`) : path.join(home, '.config', 'systemd', 'user', 'bridgecli.service');
const env = { PATH: envPath, ...Object.fromEntries(passEnv.map(k => [k, process.env[k]])) };
const body = mac ? `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(server)}</string></array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>${xml(path.join(logDir, 'server.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(path.join(logDir, 'server.log'))}</string>
</dict>
</plist>
` : `[Unit]
Description=BridgeCLI
After=network-online.target

[Service]
ExecStart="${node}" "${server}"
WorkingDirectory=${root}
${Object.entries(env).map(([k, v]) => `Environment="${k}=${v}"`).join('\n')}
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`;

if (dry) { process.stdout.write(`# ${file}\n${body}`); process.exit(0); }
const uid = process.getuid();
if (cmd === 'status') {
  const on = fs.existsSync(file);
  console.log(on ? `installed: ${file}` : 'not installed');
  if (on) console.log((mac ? run('launchctl', ['print', `gui/${uid}/${label}`]).stdout.match(/state = .*/)?.[0]
    : run('systemctl', ['--user', 'is-active', 'bridgecli']).stdout.trim()) || '(not running)');
  process.exit(0);
}
if (cmd === 'install') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak');
  fs.writeFileSync(file, body, { mode: 0o600 });
  if (mac) {
    run('launchctl', ['bootout', `gui/${uid}/${label}`]);
    const r = run('launchctl', ['bootstrap', `gui/${uid}`, file]);
    if (r.status) { console.error(r.stderr || 'launchctl failed'); process.exit(1); }
  } else {
    run('systemctl', ['--user', 'daemon-reload']);
    const r = run('systemctl', ['--user', 'enable', '--now', 'bridgecli']);
    if (r.status) { console.error(r.stderr || 'systemctl failed'); process.exit(1); }
    console.log('Tip: to keep it running after you log out:  loginctl enable-linger $USER');
  }
  console.log(`Installed. BridgeCLI now starts when you log in.\n  file: ${file}\n  log:  ${path.join(logDir, 'server.log')}`);
  if (!passEnv.includes('BRIDGE_PASSWORD')) console.log('Note: BRIDGE_PASSWORD was not set in this shell, so the service will not have it.');
} else {
  if (mac) run('launchctl', ['bootout', `gui/${uid}/${label}`]);
  else run('systemctl', ['--user', 'disable', '--now', 'bridgecli']);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  console.log('Removed. BridgeCLI will no longer start on login.');
}
