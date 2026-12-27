// 載入某一份 BridgeCLI 的程式，跑一次代打改名（renameTick）就結束。設定照 BRIDGE_CONFIG，只碰測試自己的 tmux。
import path from 'node:path';
import { pathToFileURL } from 'node:url';
if (!process.env.BRIDGE_TEST || !process.env.BRIDGE_CONFIG) throw new Error('只給測試用');
const S = await import(pathToFileURL(path.join(process.argv[2], 'lib/core/sessions.mjs')));
S.connectSessions({ BUSY_RE: /esc to interrupt|Working \(/i, queue: new Map() });
await S.renameTick();
process.exit(0);
