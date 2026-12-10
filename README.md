# BridgeCLI

Manage the Claude Code, Codex and Gemini (Antigravity) CLI sessions running in `tmux` on your computer — from a web page on your phone.

> The web UI text is in Traditional Chinese.

## Features

- **Two views per session** — a chat view (messages read from the CLI's own session files) and a CLI view (the live `tmux` terminal, with keys like Esc / Enter / arrows / Tab).
- **Start new sessions** — pick an account and a workspace folder; the session is launched inside `tmux` on the computer.
- **Resume old sessions** from history.
- **Multiple accounts** — Settings → account login lets you add another Claude account from the web page. By default the new account shares memory, rules and skills with the first account (`projects`, `agents`, `commands`, `skills`, plus `CLAUDE.md`, `settings.json`, `hooks`, `plugins`, `output-styles`, `rules` when they exist); login and usage stay separate.
- **Schedules** — run a prompt once, daily or weekly at a set time, with a chosen permission mode.
- **Voice input** — use the phone's built‑in speech recognition (Web Speech API), or a speech model running on the computer (optional, see below).
- **Push notifications** — get notified when a session finishes, asks you something, or waits for a permission decision.
- **File upload** — send a file (up to 30 MB) from the phone to the computer and reference it in a session.
- **Terminal sessions too** — sessions you start in a normal terminal with `bridgecli-run` show up on the phone as well.
- **Usage bar** — Claude plan usage (5‑hour / weekly) and Codex limits at the top of the page.
- **Claude in Chrome** — sessions started from the phone get `--chrome` automatically when the Claude in Chrome extension is installed.

## Requirements

- macOS or Linux
- Node.js **18 or newer** (the server uses top‑level `await`, `Object.hasOwn` and `Array.prototype.findLast`; Node 20 LTS recommended). No `npm install` needed — no dependencies.
- `tmux`
- The CLIs you want to use, installed and **logged in once** in a normal terminal:
  - Claude Code (`claude`)
  - Codex (`codex`) — optional
  - Gemini via the Antigravity CLI (`agy` by default) — optional
- Optional: `python3` and `zsh` for the `bin/bridgecli` helper command.
- The other helpers in `bin/` need only `sh` and `node`.

## Install & run

```sh
git clone <this-repo-url> bridgecli
cd bridgecli
# create config.json (see below), or run with built-in defaults
node server.mjs
```

The server listens on **`http://127.0.0.1:3100`** (local only). Open it on the same computer to check it works.

### Config file

- By default the server reads `config.json` next to `server.mjs`. If that file does not exist, built‑in defaults are used.
- Set `BRIDGE_CONFIG=/path/to/config.json` to use another file (it must exist).
- `BRIDGE_PORT` overrides `server.port`. `BRIDGE_PASSWORD` is the default password variable (`auth.passwordEnv`).
- Paths may start with `~/`; relative paths are resolved from the folder containing `server.mjs`.
- Runtime data (titles, pins, schedules, uploads, push keys) goes to `dataDir`, default `~/.bridgecli`.
- The "add account" feature writes the new account back into the config file, so keep it writable.

Minimal `config.json`:

```json
{
  "server": { "port": 3100 },
  "auth": { "passwordFile": "~/.bridgecli/password.txt" },
  "workspaces": [
    { "id": "home", "label": "Home", "path": "~" },
    { "id": "proj", "label": "Projects", "path": "~/Projects" }
  ]
}
```

Other top‑level fields and their defaults (see `DEFAULTS` in `server.mjs`):

| Field | Default |
|---|---|
| `dataDir` | `~/.bridgecli` |
| `tmux` | `{ "binary": "tmux", "socketName": "bridgecli", "scanSocketPrefixes": ["bridgecli-run-"] }` |
| `claude.accounts` | `[{ "id": "claude", "label": "Claude", "command": "claude", "configDir": null }]` (`configDir` null = `CLAUDE_CONFIG_DIR` or `~/.claude`) |
| `claude.chrome` | `"auto"` — add `--chrome` when Claude in Chrome is installed; `true` always, `false` never |
| `codex` | `{ "enabled": "auto", "command": "codex", "home": null }` (`home` null = `CODEX_HOME` or `~/.codex`) |
| `gemini` | `{ "enabled": "auto", "command": "agy", "brainDir": "~/.gemini/antigravity-cli/brain" }` |
| `push` | `{ "enabled": "auto" }` |
| `usage` | `{ "sources": [], "auto": true }` — see [Usage bar](#usage-bar) |
| `stt` | `{ "python": null, "model": "nvidia/nemotron-3.5-asr-streaming-0.6b", "language": "zh-CN", "idleMinutes": 10 }` |
| `ui.appName` | `BridgeCLI` |

Codex and Gemini show up automatically when their command is found on `PATH`; set `"enabled": false` to hide them.

## Phone access

To add the page to your home screen, receive push notifications and use the microphone, the phone must open it over **HTTPS**. The recommended way is [Tailscale](https://tailscale.com/) on both the computer and the phone, with `tailscale serve`:

```sh
tailscale serve --bg --https=443 http://localhost:3100
tailscale serve status        # shows the https://<machine>.<tailnet>.ts.net URL
```

Open the `https://…ts.net` URL on your phone and log in with your password.

You can also skip the password for specific Tailscale users: `tailscale serve` passes the `Tailscale-User-Login` header, and logins listed in `auth.tailscaleAllowedLogins` (or one per line in `auth.tailscaleLoginsFile`) are let in.

**Do not use `tailscale funnel` or any other way to expose this port to the public internet.** Anyone who gets in can type into your terminals.

## Optional

### Computer speech model

Set `stt.python` to a Python interpreter that has the model's packages installed. The worker script is chosen by the `stt.model` name:

| `stt.model` contains | Worker | Needs |
|---|---|---|
| `whisper` | `stt/worker_whisper.py` | `mlx_whisper` (Apple Silicon) |
| `paraformer` | `stt/worker_paraformer.py` | `funasr`, `soundfile`, `numpy`; uses macOS `afconvert` |
| anything else (default Nemotron) | `stt/worker.py` | `torch`, `transformers`, `soundfile`, `numpy`, `ffmpeg` on PATH |

`opencc` is optional (converts output to Traditional Chinese). Models are downloaded to the Hugging Face / ModelScope cache, or to `stt.modelDir` if set.

```json
"stt": { "python": "~/venvs/stt/bin/python", "model": "paraformer-zh", "language": "zh-CN", "modelDir": "/Volumes/MyDrive/models" }
```

The model can live on an external drive. If the drive is not connected, the page says so and falls back to the phone's built‑in voice input. The model is loaded on first use and closed after `idleMinutes` of inactivity.

Tested model names: `nvidia/nemotron-3.5-asr-streaming-0.6b` (`worker.py`), `mlx-community/whisper-large-v3-turbo` (`worker_whisper.py`), `paraformer-zh` (`worker_paraformer.py`).

### Push notifications

Nothing to generate by hand. When `push.enabled` is not `false` and `push/sw.js` exists, the server creates a VAPID key pair on first start (`<dataDir>/push/push-keys.json`, mode 600) and stores phone subscriptions in `push-subs.json` in the same folder (`push.dataDir` changes the location). Turn on notifications from the web page on the phone (HTTPS required; on iPhone, add the page to the home screen first).

### Start on login

One command sets it up (macOS: LaunchAgent, Linux: `systemd --user`) and restarts the server if it ever stops:

```sh
node bin/bridgecli-service.mjs install     # start now and on every login
node bin/bridgecli-service.mjs status
node bin/bridgecli-service.mjs uninstall
node bin/bridgecli-service.mjs install --print   # only show the file it would write
```

Run `install` from a shell where `BRIDGE_PASSWORD` / `BRIDGE_CONFIG` are set if you use them; they are copied into the service file (mode 600). The log goes to `~/.bridgecli/server.log`. On Linux, run `loginctl enable-linger $USER` to keep it running after you log out.

### See terminal sessions on the phone

Sessions started from the web page already run in `tmux`. To also see the ones you start yourself in a normal terminal, start them through `bin/bridgecli-run`. Each one gets its own small `tmux` server (named `bridgecli-run-…`) that the phone page finds; it looks and behaves like a normal terminal and closes when the CLI exits.

```sh
# ~/.zshrc or ~/.bashrc
export PATH="/path/to/bridgecli/bin:$PATH"
alias claude='bridgecli-run claude'
alias codex='bridgecli-run codex'
```

Set `BRIDGECLI_NO_TMUX=1` to skip it once. If `tmux` is missing, the command just runs directly.

### Usage bar

The bar at the top shows Claude plan usage (5‑hour and weekly %) and Codex limits. With `usage.sources` left empty it finds them by itself:

- **Codex** — read from Codex's own session logs (`~/.codex/sessions`). Nothing to set up.
- **Claude** — Claude Code passes your plan usage to its status line. Point the status line at `bin/bridgecli-statusline.mjs` in each account's `settings.json`:

```json
{ "statusLine": { "type": "command", "command": "/path/to/bridgecli/bin/bridgecli-statusline.mjs" } }
```

  Already have a status line? Keep it: `"command": "/path/to/bridgecli/bin/bridgecli-statusline.mjs -- your-old-command"`. Numbers appear after the next reply in a Claude session (subscription plans only).

`usage.sources` can list your own sources instead: `{ "label": "…", "file": "…" }` or `{ "label": "…", "argv": ["…"] }`, each giving JSON like `{"limits":[{"kind":"five_hour","percentUsed":12,"resetsAt":"…"}]}`.

### Claude in Chrome

If the Claude in Chrome extension is installed, sessions started from the phone get `--chrome` so they can use your browser. Set `"claude": { "chrome": false }` to turn it off (or `true` to always add it).

## macOS permissions

If the project or your workspaces are inside **Downloads**, **Documents** or **Desktop**, macOS may block access. Allow it in **System Settings → Privacy & Security → Files and Folders** (for Terminal, or for `node` when started by a LaunchAgent).

## Security

- The server only listens on `127.0.0.1`. Reach it from your phone only through a private network such as Tailscale.
- Set a password (`auth.passwordFile` or the `BRIDGE_PASSWORD` variable). Keep the password file private (`chmod 600`). The login cookie is `Secure`, so password login needs HTTPS.
- Never expose it to the public internet: whoever can open the page can run commands on your computer through the CLIs.

## License

[MIT](LICENSE)

---

## 繁體中文

用手機網頁管理電腦上跑在 `tmux` 裡的 Claude Code、Codex、Gemini（Antigravity）CLI 對話。

> 網頁介面是繁體中文。

### 功能

- **兩種看法**：對話（讀 CLI 自己的對話存檔）和 CLI（直接看 `tmux` 終端機畫面，可按 Esc、Enter、方向鍵、Tab）。
- **開新對話**：選帳號和工作資料夾，在電腦的 `tmux` 裡開一個新對話。
- **接回舊對話**：從歷史紀錄接著做。
- **多帳號**：設定 → 帳號登入，可以從網頁加另一個 Claude 帳號。預設跟第一個帳號共用記憶、規則、技能（`projects`、`agents`、`commands`、`skills`，有的話再加 `CLAUDE.md`、`settings.json`、`hooks`、`plugins`、`output-styles`、`rules`）；登入資料和額度各自一份。
- **排程**：指定時間跑一次、每天或每週，可選權限模式。
- **語音輸入**：可選手機內建語音辨識（Web Speech API），或電腦上的語音模型（選用，見下面）。
- **推播通知**：對話做完、在問你、或在等你允許時跳通知。
- **上傳檔案**：手機傳檔案到電腦（上限 30 MB），在對話裡引用。
- **終端機開的也看得到**：在一般終端機用 `bridgecli-run` 開的對話，手機也看得到。
- **用量條**：頁面上方顯示 Claude 額度（5 小時／每週）和 Codex 額度。
- **Claude in Chrome**：裝了 Claude in Chrome 擴充，手機開的對話自動帶 `--chrome`。

### 需要什麼

- macOS 或 Linux
- Node.js **18 以上**（程式用到 top-level `await`、`Object.hasOwn`、`Array.prototype.findLast`；建議 Node 20 LTS）。不用 `npm install`，沒有相依套件。
- `tmux`
- 要用的 CLI 先裝好，並在一般終端機**登入過一次**：
  - Claude Code（`claude`）
  - Codex（`codex`），選用
  - Gemini：用 Antigravity CLI（預設指令 `agy`），選用
- 選用：`bin/bridgecli` 小指令要 `python3` 和 `zsh`。
- `bin/` 裡其他小指令只要 `sh` 和 `node`。

### 安裝與啟動

```sh
git clone <this-repo-url> bridgecli
cd bridgecli
# 照下面寫一份 config.json，或直接用內建預設值
node server.mjs
```

伺服器只聽 **`http://127.0.0.1:3100`**（只限本機）。先在同一台電腦打開確認能用。

#### 設定檔

- 預設讀 `server.mjs` 旁邊的 `config.json`；沒有這個檔就用內建預設值。
- 設 `BRIDGE_CONFIG=/path/to/config.json` 可改讀別的檔（檔案一定要存在）。
- `BRIDGE_PORT` 可蓋過 `server.port`；`BRIDGE_PASSWORD` 是預設的密碼環境變數（`auth.passwordEnv`）。
- 路徑可用 `~/` 開頭；相對路徑以 `server.mjs` 所在資料夾為準。
- 執行時的資料（標題、釘選、排程、上傳檔、推播金鑰）放在 `dataDir`，預設 `~/.bridgecli`。
- 「加帳號」會把新帳號寫回設定檔，設定檔要可以寫。

最小的 `config.json` 範例和其他欄位預設值，見上面英文段的程式碼區塊和表格（欄位名稱相同）。

Codex、Gemini 的指令在 `PATH` 找得到就自動出現；設 `"enabled": false` 可隱藏。

### 手機連線

手機要用 **HTTPS** 網址打開，才能加到主畫面、收通知、用麥克風。建議電腦和手機都裝 [Tailscale](https://tailscale.com/)，用 `tailscale serve`：

```sh
tailscale serve --bg --https=443 http://localhost:3100
tailscale serve status        # 會顯示 https://<機器名>.<tailnet>.ts.net 網址
```

手機打開那個 `https://…ts.net` 網址，輸入密碼登入。

也可以讓指定的 Tailscale 帳號免密碼：`tailscale serve` 會帶 `Tailscale-User-Login` 標頭，列在 `auth.tailscaleAllowedLogins`（或 `auth.tailscaleLoginsFile` 一行一個）的帳號直接放行。

**不要用 `tailscale funnel` 或任何方法把這個連接埠開到公開網路。** 進得來的人就能在你的終端機打字。

### 選用功能

#### 電腦上的語音模型

`stt.python` 指向裝好模型套件的 Python。用哪支程式看 `stt.model` 的名字：

| `stt.model` 含有 | 程式 | 要裝 |
|---|---|---|
| `whisper` | `stt/worker_whisper.py` | `mlx_whisper`（Apple Silicon） |
| `paraformer` | `stt/worker_paraformer.py` | `funasr`、`soundfile`、`numpy`；用 macOS 的 `afconvert` |
| 其他（預設 Nemotron） | `stt/worker.py` | `torch`、`transformers`、`soundfile`、`numpy`，`PATH` 上要有 `ffmpeg` |

`opencc` 選裝（把結果轉成繁體）。模型下載到 Hugging Face／ModelScope 快取，有設 `stt.modelDir` 就放那裡。範例設定見英文段。

模型可以放外接碟；碟沒接時，網頁會說明是外接碟沒接，並改用手機內建語音。模型第一次用時才載入，閒置 `idleMinutes` 分鐘後自動關掉。

實際測過的模型名稱：`nvidia/nemotron-3.5-asr-streaming-0.6b`（`worker.py`）、`mlx-community/whisper-large-v3-turbo`（`worker_whisper.py`）、`paraformer-zh`（`worker_paraformer.py`）。

#### 推播通知

不用自己產生金鑰。`push.enabled` 不是 `false` 且有 `push/sw.js` 時，伺服器第一次啟動會自動產生 VAPID 金鑰（`<dataDir>/push/push-keys.json`，權限 600），手機的訂閱存在同資料夾的 `push-subs.json`（`push.dataDir` 可改位置）。在手機網頁上打開通知即可（要 HTTPS；iPhone 要先加到主畫面）。

#### 開機自動啟動

一個指令裝好（macOS 用 LaunchAgent，Linux 用 `systemd --user`），程式停掉會自己重開：

```sh
node bin/bridgecli-service.mjs install     # 現在就開，以後每次登入都開
node bin/bridgecli-service.mjs status
node bin/bridgecli-service.mjs uninstall
node bin/bridgecli-service.mjs install --print   # 只印出要寫的檔，不動任何東西
```

有用 `BRIDGE_PASSWORD`、`BRIDGE_CONFIG` 的話，在設好這兩個的終端機裡跑 `install`，會一起寫進服務檔（權限 600）。紀錄在 `~/.bridgecli/server.log`。Linux 要登出後還繼續跑，再打 `loginctl enable-linger $USER`。

#### 終端機開的對話也在手機上看

網頁開的對話本來就在 `tmux` 裡。自己在一般終端機開的，改用 `bin/bridgecli-run` 開，手機就看得到：每個對話有自己的小 `tmux`（名字 `bridgecli-run-…`），用起來跟一般終端機一樣，CLI 結束就關掉。設法見英文段（加 `alias claude='bridgecli-run claude'`）。單次不要包：`BRIDGECLI_NO_TMUX=1`。沒裝 `tmux` 就直接跑。

#### 用量條

`usage.sources` 留空時自己找：

- **Codex**：讀 Codex 自己的紀錄（`~/.codex/sessions`），不用設定。
- **Claude**：Claude Code 會把額度交給狀態列。在每個帳號的 `settings.json` 把 `statusLine` 指到 `bin/bridgecli-statusline.mjs`（寫法見英文段）。原本有狀態列的，用 `bridgecli-statusline.mjs -- 原本的指令` 串起來。Claude 對話下一次回覆後就有數字（只有訂閱方案有）。

#### Claude in Chrome

裝了 Claude in Chrome 擴充，手機開的 Claude 對話會自動帶 `--chrome`，可以用你的瀏覽器。不要的話設 `"claude": { "chrome": false }`（`true` 是一律帶）。

### macOS 權限

專案或工作資料夾放在 **下載項目**、**文件**、**桌面** 底下時，macOS 可能擋住讀取。到 **系統設定 → 隱私權與安全性 → 檔案與資料夾** 允許終端機（或用 LaunchAgent 啟動時允許 `node`）。

### 安全

- 伺服器只聽 `127.0.0.1`。手機只透過 Tailscale 這類私人網路連進來。
- 一定要設密碼（`auth.passwordFile` 或 `BRIDGE_PASSWORD` 環境變數），密碼檔權限設 `chmod 600`。登入 cookie 有 `Secure`，密碼登入要 HTTPS。
- 不要公開到網路：打得開這個網頁的人，就能透過 CLI 在你的電腦上跑指令。

### 授權

[MIT](LICENSE)：可以自由使用、修改、散布，保留著作權聲明即可。
