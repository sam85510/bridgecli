# Windows 實測表 · Windows testing checklist

The Windows test target is **Ubuntu on WSL2** with a browser on Windows. Windows 原生伺服器尚未支援。GitHub 的 Windows 測試只檢查共用程式，Ubuntu 測試只驗證 Linux 部分。兩者都無法驗證 Windows 與 WSL2 之間的連線。

[安裝步驟](guide.zh-TW.md#windows) · [Installation](guide.md#windows) · [Contributing](../CONTRIBUTING.md)

## 測試環境 / Environment

- PowerShell 執行 `wsl -l -v`，確認 Ubuntu 的 VERSION 是 2。Record the Windows version, Ubuntu release and browser version.
- 在 Ubuntu 執行下面的指令，從 Linux 家目錄的開發副本測試。Use a separate test environment with no production sessions. Keep configs, credentials and raw logs private.

```sh
cd ~/bridgecli-dev
git rev-parse --short HEAD
node --version
tmux -V
bash tests/terminal-smoke.sh
```

Start with the offline checks in [CONTRIBUTING.md](../CONTRIBUTING.md#測試--checks). For live tests, use only accounts you control and expect normal provider usage charges. 登入、條款、付費操作和權限核准都由本人決定。沒有帳號或無法測的項目請註明原因。不要停止別人使用中的伺服器。

## 可貼到 PR 的紀錄 / Copy into the PR

填寫每次實測的環境與結果。Use Pass, Fail or Not tested, with a short reason. Copy only the rows relevant to your change. These blanks are a template, not a compatibility claim.

| # | 測試 / Test | 預期結果 / Expected result | 結果與備註 / Result |
|---|---|---|---|
| 1 | WSL2 安裝 / Install | Ubuntu can run Node and tmux. The isolated terminal check prints `reply-bridgecli`. | — |
| 2 | 啟動 / Start | Run `node server.mjs` in Ubuntu. Open `http://127.0.0.1:3100` from Windows and confirm the session list loads. | — |
| 3 | 對話 / Chat | Test each installed CLI separately. Start a disposable chat, send a short message and confirm a reply in the browser. List the CLI versions tried. | — |
| 4 | 終端機 / Terminal | Switch views and confirm Enter, arrows and Esc work in the test session. | — |
| 5 | 帳號 / Accounts | With two authorized accounts, check that login and quota readings stay separate. | — |
| 6 | 換家 / Handoff | Switch providers in a test chat. Verify the divider, earlier messages and one list entry after reload. | — |
| 7 | 額度 / Usage | Compare available readings with the CLI. Missing readings must not appear as confirmed zero usage. | — |
| 8 | 手機 / Phone | On a private network with password and HTTPS configured, open the private address and reply. Never expose port 3100 publicly. | — |
| 9 | 通知 / Notifications | If supported and authorized, check one completion notification. Record browser and permission state. | — |
| 10 | 重啟 / Restart | Restart only your test server. Check history and rejoin a test chat. Record any change to the URL or session list. | — |
| 11 | 瀏覽器 / Chrome | Record which browser and extension are reachable. Do not assume a Windows browser is detected inside WSL2. Keep approvals enabled. | — |

如果 Windows 開不了頁面，先在 Ubuntu 內用同一網址檢查。記錄兩端結果並檢查 WSL 的 localhost 轉送設定。不要關閉防火牆或把服務改成對外監聽。

When reporting a failure, include the row number, the first failing step, what happened on each side of the WSL boundary and a redacted error. [回報錯誤 / Report a bug](https://github.com/sam85510/bridgecli/issues/new?template=bug.yml)
