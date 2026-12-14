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
- **Handoff from your main Claude window** — write a handoff ticket in your main Claude window (desktop app or terminal), let another account, Codex or Gemini pick it up in BridgeCLI, and the conclusion is sent back to the main window (optional, see below).
- **Switch provider mid-task** (換家) — continue a conversation with another account, Codex or Gemini: BridgeCLI first lists what differs between the two sides (permission mode, tools), then opens a new session that picks up the recent conversation. The original stays as it was.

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
| `handoff.tickets` | `{ "format": "markdown-sidecar", "directory": "~/.bridgecli/handoff" }` — see [Handoff](#handoff-from-your-main-claude-window); `null` turns it off |
| `usage` | `{ "sources": [], "auto": true }` — see [Usage bar](#usage-bar) |
| `stt` | `{ "python": null, "model": "nvidia/nemotron-3.5-asr-streaming-0.6b", "language": "zh-CN", "idleMinutes": 10 }` |
| `ui.appName` | `BridgeCLI` |
| `notify.managerTitle` | `""` — see [A manager window](#a-manager-window) |
| `updates` | `{ "check": true, "intervalHours": 12 }` — see [Update checks](#update-checks) |
| `role.repository` | the role machine starter kit on GitHub; `null` hides Settings → 角色機 |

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

## Recommended setup

### A manager window

Keep one Claude session open as your "manager" and give it a title such as `管理` (or anything you like). Put a piece of that title in `notify.managerTitle`:

```json
{ "notify": { "managerTitle": "管理" } }
```

BridgeCLI then sends a message (prefixed `【BridgeCLI 自動回報】`) into that session when something goes wrong, so it can look into it without you copying error text around:

- the web page hits a script error (from any phone or computer);
- a new session fails to start or is not ready after 90 seconds — the message includes the full text you typed, so nothing is lost;
- a new version of BridgeCLI or the role machine is out (see below).

The same event is sent at most once an hour. Leave `managerTitle` empty to turn this off.

### Role machine (optional)

The [role machine starter kit](https://github.com/sam85510/role-machine-starter) (角色機入門包, Traditional Chinese) gives your Claude sessions emoji titles, auto‑sorted sections, and notes and daily logs that survive closing a window. In BridgeCLI open Settings → 角色機（選裝）→ 幫我裝: it opens a Claude session that explains what will change and installs only after you agree. The kit is updated regularly.

### Update checks

Every 12 hours BridgeCLI asks GitHub whether BridgeCLI itself or the role machine kit has a newer version, and shows a bar at the top of the page with how to update:

- BridgeCLI installed with `git clone`: run `git -C <folder> pull`, then restart BridgeCLI.
- Role machine: tell any Claude session 「幫我更新角色機」.

Turn it off in Settings → 自動檢查更新, or with `"updates": { "check": false }`. Only the latest commit of the two public repos is read; nothing about your computer is sent.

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

### Handoff from your main Claude window

Take a piece of work out of your main Claude Code window (in the Claude desktop app or a terminal), let another Claude account, Codex or Gemini work on it in BridgeCLI, and get the conclusion back in the main window. Do the setup below first.

1. In the main window, type `/handoff`. Claude writes a handoff ticket (what to do, your own words, what is decided, file paths) and shows where it saved it.
2. In BridgeCLI: **＋ → 交接單 (Handoff tickets)** → pick the ticket → pick who takes it → press **接交接單 (Take ticket)**. A new session opens and reads the ticket. If it stops at a login or "trust this folder" prompt, press **看畫面 (Show screen)** and answer it.
3. Work or discuss there. When the work is done, or when you say **"write handoff"** (or 「寫交接」「寫結論」), it writes the conclusion (asked to stay under 1,000 words) to the conclusion file.
4. BridgeCLI picks up the saved conclusion within a few seconds and sends it to the main window (up to the first 3,000 characters, plus the path of the full file). The main window is asked to sum it up in a sentence or two and carry on.

Keep BridgeCLI and the original main window open until you see the conclusion arrive there.

**Setup** (once). Run these from the root of the BridgeCLI folder; you can paste this section to your AI and ask it to do it. Stop and check first if a file with the same name already exists at the destination.

```sh
# 1. put bridgecli-handoff on PATH (any folder on your PATH works)
mkdir -p ~/.local/bin
ln -s "$PWD/bin/bridgecli-handoff" ~/.local/bin/bridgecli-handoff

# 2. install the /handoff command for Claude Code
mkdir -p ~/.claude/commands
cp -i handoff/handoff.md ~/.claude/commands/handoff.md

# 3. restart BridgeCLI if it was started before this feature existed
```

- Optional: save a second copy of `handoff.md` under a name in your own language (for example `交接.md`, which gives you `/交接`).
- Needs `python3` on the computer: check with `python3 --version`. If `~/.local/bin` is not on your `PATH`, skip step 1 and replace `bridgecli-handoff` in the copied `handoff.md` with the full path in quotes.
- Delivery uses the Claude CLI on the computer running BridgeCLI. If BridgeCLI cannot find `claude`, set `BRIDGECLI_HANDOFF_CLAUDE` to its full path.
- An account with its own config folder (`CLAUDE_CONFIG_DIR`) that does not share `commands` needs its own copy of `handoff.md` in `<that folder>/commands/`.
- Claude windows that were already open get `/handoff` after you restart them (or in a new window). `/handoff` works in Claude Code sessions, which can run local commands; it does not work in a plain chat.

**How it works / limits**

- Tickets are plain-text files in `~/.bridgecli/handoff`: `<ticket>.md`, `<ticket>.md.json` (which window wrote it, its working folder and session id), `<ticket>.md.result.md` (the conclusion), `<ticket>.md.state` (delivery state).
- **What goes where**: the ticket stays on your computer, but the session that takes it reads it, so its content goes to whichever account or AI service you pick. Delivering the conclusion also passes part of it through Claude. Leave secrets and unneeded personal data out of tickets, and pick a taker you are fine sharing them with.
- **Delivery**: BridgeCLI runs one short `claude -p` (Haiku, with `ToolSearch`, `ListAgents` and `SendMessage` allowed) under the config folder the main window used, to pass the message on. Each delivery uses a little of that account's usage; check which account that config folder is logged in to.
- The main window is found by its session id and its title. A clear, unique title helps; avoid renaming it before the conclusion arrives. A new window with the same name cannot stand in for a closed one.
- A saved conclusion is not the same as a delivered one. `<ticket>.md.state` says `Delivered`, or why not (window closed or not found, `claude` not found, not logged in), and the conclusion stays in its file. After fixing the cause, save the conclusion file again (non-empty) and BridgeCLI sends it again.
- Codex and Gemini may ask for permission while reading the ticket or writing the conclusion. Check the paths and allow only what this ticket needs; if one cannot write the file, ask it to show the conclusion and save it yourself.
- The main window and BridgeCLI must run on the same computer as the same user.
- Using a different ticket folder: set `BRIDGECLI_HANDOFF_DIR` for the main window and set `handoff.tickets` to `{ "format": "markdown-sidecar", "directory": "<same absolute path>" }` in BridgeCLI's config, then restart both.
- `"handoff": { "tickets": null }` turns the feature off. Setting `handoff.tickets.launchArgv` (with `format` and an existing `directory`) replaces the built-in behaviour with your own command; BridgeCLI then neither sends the first prompt nor delivers conclusions.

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
- **從主視窗交接**：在主要的 Claude 視窗（桌面 App 或終端機）寫一張交接單，到 BridgeCLI 選別的帳號、Codex 或 Gemini 接手，結論自動傳回主視窗（選用，見下面）。
- **做到一半換家**：對話做到一半，換別的帳號、Codex 或 Gemini 接著做。換之前先列出兩邊哪裡不一樣（權限模式、工具），確認後開一個新對話，接上前面聊的內容；原本的對話留著不動。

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
git clone https://github.com/sam85510/bridgecli.git bridgecli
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

### 建議用法

#### 開一個管理視窗

留一個 Claude 對話當「管理視窗」，標題取個好認的字，例如「管理」。把標題裡的一段字寫進設定：

```json
{ "notify": { "managerTitle": "管理" } }
```

之後出了這些事，BridgeCLI 會自動傳一則「【BridgeCLI 自動回報】」給管理視窗，讓它去查，不用你自己貼錯誤訊息：

- 網頁出錯（手機或電腦都算）。
- 開新對話失敗，或開了 90 秒還沒好。訊息裡會附上你原本打的全文，字不會弄丟。
- BridgeCLI 或角色機有新版（見下面）。

同一件事一小時只通知一次。`managerTitle` 留空就不通知。

#### 角色機（選裝）

[角色機入門包](https://github.com/sam85510/role-machine-starter)讓 Claude 換視窗也不失憶：視窗標題有 emoji 和號碼、自動分區、開工讀筆記、收工記日誌。在 BridgeCLI 的「設定 → 角色機（選裝）→ 幫我裝」，會開一個 Claude 對話，先講會改什麼，你說好才裝。入門包會定期更新。

#### 自動檢查更新

BridgeCLI 每 12 小時到 GitHub 看一次 BridgeCLI 和角色機入門包有沒有新版，有的話頁面上方會出現一條提示，寫怎麼更新：

- 用 `git clone` 裝的 BridgeCLI：跑 `git -C <資料夾> pull`，再重開 BridgeCLI。
- 角色機：在任一個 Claude 對話打「幫我更新角色機」。

不想檢查，到「設定 → 自動檢查更新」關掉，或在設定檔寫 `"updates": { "check": false }`。只讀這兩個公開專案的最新版本，不會傳你電腦上的任何資料出去。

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

#### 從主視窗交接

把一件事從主要的 Claude Code 視窗（Claude 桌面 App 或終端機裡）拿出來，交給別的 Claude 帳號、Codex 或 Gemini 在 BridgeCLI 裡做，做完結論回到主視窗。第一次用先照下面裝好。

1. 在主視窗打 `/handoff`：Claude 會寫一張交接單（要做什麼、你的原話、已經定的、相關檔案路徑），並告訴你存在哪裡。
2. 到 BridgeCLI：**＋ → 交接單** → 點那張單 → 選誰接 → 按**接交接單**。會開一個新對話，先讀單子。如果停在登入或「信任這個資料夾」，按**看畫面**回答。
3. 在那邊做事或討論。事情做完，或你說**「寫交接」**（「寫結論」、write handoff 也可以），它會把結論（請它控制在 1000 字內）寫進結論檔。
4. BridgeCLI 幾秒內看到結論檔，就把結論傳回主視窗（最多前 3000 字，加上全文檔案的路徑）。主視窗會被要求用一兩句跟你講重點，再接著原本的事。

看到結論回到主視窗之前，BridgeCLI 和原本的主視窗都不要關。

**安裝**（做一次）。在 BridgeCLI 資料夾最上層執行；可以把這一節整段貼給你的 AI，請它照著裝。目的地已經有同名檔案的話，先停下來確認。

```sh
# 1. 讓 bridgecli-handoff 在 PATH 裡（PATH 裡任何一個資料夾都可以）
mkdir -p ~/.local/bin
ln -s "$PWD/bin/bridgecli-handoff" ~/.local/bin/bridgecli-handoff

# 2. 把 /handoff 指令裝進 Claude Code
mkdir -p ~/.claude/commands
cp -i handoff/handoff.md ~/.claude/commands/handoff.md

# 3. BridgeCLI 如果是加這個功能之前就開著的，重開一次
```

- 選用：想用中文指令，把 `handoff.md` 另存一份叫 `交接.md`，就能打 `/交接`。
- 電腦要有 `python3`：用 `python3 --version` 確認。`~/.local/bin` 不在 `PATH` 裡的話，第 1 步跳過，改成把複製過去的 `handoff.md` 裡的 `bridgecli-handoff` 換成加了引號的完整路徑。
- 傳回去用的是跑 BridgeCLI 那台電腦上的 Claude 指令。BridgeCLI 找不到 `claude` 時，把 `BRIDGECLI_HANDOFF_CLAUDE` 設成它的完整路徑。
- 有自己設定資料夾（`CLAUDE_CONFIG_DIR`）、又沒有共用 `commands` 的帳號，要在 `<那個資料夾>/commands/` 也放一份 `handoff.md`。
- 已經開著的 Claude 視窗，重開那個視窗（或開新的）才會有 `/handoff`。`/handoff` 要在能跑本機指令的 Claude Code 對話裡用，一般聊天不行。

**怎麼運作、有什麼限制**

- 交接單是一般的文字檔，放在 `~/.bridgecli/handoff`：`<單子>.md`、`<單子>.md.json`（哪個視窗寫的、它的工作資料夾和對話編號）、`<單子>.md.result.md`（結論）、`<單子>.md.state`（有沒有傳到）。
- **資料會到哪裡**：交接單存在你的電腦，但接手的對話會讀它，所以內容會交給你選的那個帳號或 AI 服務；傳回結論時，部分結論也會經過 Claude。密碼、金鑰和不必要的個資不要寫進交接單，選你放心交給它的接手對象。
- **怎麼傳回去**：BridgeCLI 用主視窗那個設定資料夾跑一次很短的 `claude -p`（Haiku，允許 `ToolSearch`、`ListAgents`、`SendMessage`）把話帶到。每傳一次會用到那個帳號一點額度；先確認那個設定資料夾登入的是哪個帳號。
- 是照主視窗的對話編號和標題找它的：取一個清楚、不重複的標題比較好認，收到結論前不要改名。主視窗關掉後，開一個同名的新視窗也接不上。
- 結論檔存好，不等於傳到了。`<單子>.md.state` 會寫 `Delivered`（傳到了），或沒傳到的原因（主視窗關了或找不到、找不到 `claude`、沒登入），結論都留在檔案裡。排除原因後，把結論檔再存一次（不能是空的），BridgeCLI 會再傳一次。
- Codex、Gemini 讀單或寫結論時可能會問要不要允許。先看清楚路徑，只允許這張單需要的；寫不了檔的話，請它把結論顯示出來，你自己存。
- 主視窗和 BridgeCLI 要在同一台電腦、同一個使用者帳號下。
- 想換交接單資料夾：主視窗那邊設 `BRIDGECLI_HANDOFF_DIR`，BridgeCLI 設定檔把 `handoff.tickets` 設成 `{ "format": "markdown-sidecar", "directory": "<同一個完整路徑>" }`，兩邊都重開。
- 不要這個功能：`"handoff": { "tickets": null }`。設了 `handoff.tickets.launchArgv`（加上 `format` 和已經存在的 `directory`）就改用你自己的指令接單，BridgeCLI 不貼第一句、也不幫你傳結論。

### macOS 權限

專案或工作資料夾放在 **下載項目**、**文件**、**桌面** 底下時，macOS 可能擋住讀取。到 **系統設定 → 隱私權與安全性 → 檔案與資料夾** 允許終端機（或用 LaunchAgent 啟動時允許 `node`）。

### 安全

- 伺服器只聽 `127.0.0.1`。手機只透過 Tailscale 這類私人網路連進來。
- 一定要設密碼（`auth.passwordFile` 或 `BRIDGE_PASSWORD` 環境變數），密碼檔權限設 `chmod 600`。登入 cookie 有 `Secure`，密碼登入要 HTTPS。
- 不要公開到網路：打得開這個網頁的人，就能透過 CLI 在你的電腦上跑指令。

### 授權

[MIT](LICENSE)：可以自由使用、修改、散布，保留著作權聲明即可。
