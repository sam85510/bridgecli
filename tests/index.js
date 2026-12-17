// 讓 `node --test tests/` 能直接跑：Node 把資料夾當成一個檔，會來讀這份 index.js。
// 這裡依序載入每份檢查（同一個程序裡一項一項跑）。
// 想平行跑快一點：node --test tests/*.test.mjs（不要只打 node --test，會連 push/test-push.mjs 一起跑）。
// server-model、server-setup、page-model、page-setup 放進這裡同一個程序會跑完不結束，所以不列；全部要跑用：node --test --test-concurrency=1 tests/*.test.mjs（92 項）
'use strict';
(async () => {
  // 看門要第一個載入：同時只跑一組（別人在跑就退出），跑完檢查有沒有沒關的伺服器、假 CLI、Chrome、tmux
  const g = await import('./lib/run-guard.mjs');
  if (!g.takeLock()) process.exit(75);
  g.guard();
  for (const f of ['other-models', 'server-file', 'server-guard', 'server-stt', 'server-stt-engine', 'server-account', 'server-public', 'server-switch', 'server-ticket', 'server-desktop', 'server-queue', 'server-compact', 'server-noask', 'server-multiacct', 'server-resume-choice', 'server-suggest', 'page', 'page-rejoin', 'page-suggest', 'server-manager-owner', 'page-exit-confirm', 'page-switch-race', 'server-broken21b', 'page-broken21b', 'server-usage-detail', 'page-usage-detail', 'server-remote-control', 'page-mac-entries', 'server-push-one', 'server-trial', 'server-main-account', 'page-main-account', 'server-cli-title', 'bugreport', 'perf', 'server-bug-perf', 'page-bug-perf', 'page-cliver', 'cli-versions', 'run-guard', 'regress-server', 'regress-page']) {
    await import(`./${f}.test.mjs`);
  }
})();
