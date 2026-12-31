# BridgeCLI · User guide

[Home](../README.md) · [繁體中文](guide.zh-TW.md)

[Versions](#versions) · [Features](#features) · [Requirements](#requirements) · [Install and run](#install-and-run) · [Phone access](#phone-access) · [Recommended setup](#recommended-setup) · [Optional](#optional) · [Mac App (v0.5.0 Beta)](#mac) · [Windows via WSL2 (v0.1.0 Beta, not tested yet)](#windows) · [macOS permissions](#macos-permissions) · [Security](#security) · [License](#license)

Manage the Claude Code, Codex and Gemini (Antigravity) CLI sessions running in `tmux` on your computer — from a web page on your phone.

> The web page comes in English and Traditional Chinese. It follows your browser's language; change it in Settings → Display → Language.

## Versions

Everything here is **Beta**. Expect rough edges, and keep your CLIs' own terminals as a fallback.

| # | Version | Status | Tested so far |
|---|---|---|---|
| 1 | Web (server + phone page) | **v0.12.0 Beta** | Used daily on macOS by the author. Automated tests pass on macOS. The clean-machine install check was last run on v0.9.9 with Claude Code, and on v0.9.5 with only Codex installed. Linux is not tested regularly. |
| 2 | Mac App | **v0.5.0 Beta** | A native window for the web page, a background helper, macOS notifications, a notch pill (Dynamic Island style, switch between sessions left and right) and a Providers section in Settings. Builds from source (with or without an Apple Development certificate) and passes its offline tests. Real-world use is short; after a reboot, the background helper starting the server on its own has not been tested yet. |
| 3 | Windows (WSL2) | **v0.1.0 Beta** | **Not tested yet.** The steps below are the Linux steps run inside WSL2. |

## Features

- **Resize the sidebar** by dragging the divider beside the chat list on desktop. The page processes the last position in each frame and saves the width when you release it.
- **Dismiss a pending check** when a quota limit delays a CLI version test. This hides the notice for that provider and version. BridgeCLI still retries and reports failures.
- **English or Traditional Chinese** — the page, its buttons and its notifications. Chat messages, session titles and names you typed stay as written. Some interface text remains in Chinese, including the previous session label in the screenshot. Also in Chinese: the Mac App's own windows and system notifications, and the instructions BridgeCLI sends to the AI (for example `繼續`, and the handoff text when you switch provider).
- **Send again after a dropped connection** — if the computer can't be reached when you send a regular message in an existing chat, the message stays in this device's browser and is sent once you reconnect. A slash command that is still unsent after 15 seconds is not resent automatically; you are asked to confirm first. Automatic retries stop after 7 days. To remove unsent messages, go to Settings → Other → **Unsent messages** and select **Clear**. Clearing site data also deletes them.
- **Swipe left to close a chat** — on a phone or tablet, swipe a chat left in the list, then tap **Close**, or swipe farther left and release. The chat leaves the list first and the close request is sent after 5 seconds unless you tap **Undo**. Closing another chat within 5 seconds restarts the countdown, and **Undo** restores all of them. If you switch apps or tabs, or close the page, during the countdown, the close request is sent right away and **Undo** is no longer available. If the list shows a chat as still working, BridgeCLI asks first; if an idle chat starts working during the countdown, it goes back to the list and is not closed. Chats that can only be closed in the desktop app (shown with a lock) have no **Close** button when you swipe.
- **Handle several chats at once** — tap **Select** above the list, pick chats, or tap the name of an expanded section to pick the chats listed in it, then close, pin or move them to another section together. When everything you picked (not counting scheduled chats) is already pinned, the button changes to **Unpin**. Locked chats are not closed, and scheduled chats are not pinned. On a computer you can also hold ⌘ or Ctrl and click a chat to start, hold Shift to pick a range, and press Esc to leave.
- **Zoom images** — open an image in a chat, then pinch or double-tap to zoom, drag to look around, and double-tap to reset. On a computer, double-click to zoom or reset, and drag with the left mouse button.
- **See your last screen first** — when a phone or tablet has unloaded the page in the background, it has to reload. BridgeCLI first shows your last list and up to 40 recent messages from the chat you had open, then updates once connected. When space is short, only the list is saved, or nothing. This copy stays in the browser on this device (browsers on a computer save one too); anything older than 12 hours is not shown on reload. If your sign-in has expired, the copy is cleared once the page hears back from the computer; until then the old content may be visible. Clearing site data also deletes it.
- **Swipe right to go back** — on a phone, swipe right anywhere in a chat to return to the session list.
- **Two views per session** — a chat view (messages read from the CLI's own session files) and a CLI view (the live `tmux` terminal, with keys like Esc / Enter / arrows / Tab).
- **Start new sessions** — pick an account and a workspace folder; the session is launched inside `tmux` on the computer.
- **Resume old sessions** from history. A closed session shows a **Rejoin session** button in place of the input box; text you had typed stays. When Claude asks whether to resume from a summary, BridgeCLI can answer for you (config `claude.resumeChoice`: `summary` / `full` / `off`; default `summary`).
- **Suggested next message** — when Claude shows a suggested next prompt (grey text) in its input box, a button above the input box fills it in for you (it does not send). Claude only.
- **Confirm before /exit** — sending exactly `/exit` or `/quit` from the chat view asks first, so a session is not closed by accident (typing it in the CLI view is not intercepted).
- **Multiple accounts** — Settings → account login lets you add another Claude account from the web page. By default the new account shares memory, rules and skills with the first account (`projects`, `agents`, `commands`, `skills`, plus `CLAUDE.md`, `settings.json`, `hooks`, `plugins`, `output-styles`, `rules` when they exist); login and usage stay separate. Codex and Gemini (Antigravity `agy`) can also have a second, third… account: in Settings → account login → "Add an account", pick Codex or Gemini, give it a name, then press **Log in** on the new row. Each account gets its own folder under the data folder (`~/.bridgecli/accounts/<id>`), its own login, usage and session list, and shows up when you start or switch a session. Codex accounts use their own `CODEX_HOME` and log in with `codex login --device-auth` (works from the phone). Gemini accounts run `agy` with `HOME` set to the account folder and the login token stored in a file there (`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`), so your first Gemini login in the macOS Keychain is never touched; the account folder links back to the rest of your home folder so `~/...` paths still work. Your first Codex/Gemini account stays exactly as it was.
- **Schedules** — run a prompt once, daily or weekly at a set time, with a chosen permission mode.
- **Voice input** — use the phone's built‑in speech recognition (Web Speech API), or a speech model running on the computer (optional, see below).
- **Push notifications** — get notified when a session finishes, asks you something, or waits for a permission decision.
- **File upload** — send a file (up to 30 MB) from the phone to the computer and reference it in a session.
- **Terminal sessions too** — sessions you start in a normal terminal with `bridgecli-run` show up on the phone as well.
- **Usage bar** — Claude plan usage (5‑hour / weekly) and Codex limits at the top of the page. Tap the usage ring, then **Usage details**.
- **Usage details** — for the last 7, 30 or 90 days: use per day, the hours you use most, the share by model and workspace folder, and a one‑year heat map you can save as an image. Tap a day, hour, model or folder to filter the rest. Claude, Codex and Gemini are shown separately (their units differ, so they are not added together). **High-usage sessions** lists the sessions that used the most, with a Compact button on the ones that are idle. When available, sessions without a title show their folder name and the first sentence of the task. Numbers come from each tool's local session logs; Gemini may show less than its quota page.
- **Continue when the quota is back** — when a session stops because a Claude or Codex limit was reached, BridgeCLI tries once to send `繼續` (continue) after it confirms that the quota has reset, as long as the session is still idle and unchanged. **On by default**; this uses your quota without asking. Turn it off in Settings → Display → Resume automatically when quota resets.
- **Claude in Chrome** — sessions started from the phone get `--chrome` automatically when the Claude in Chrome extension is installed.
- **Auto-compact from the menu** — in a Claude session, the small menu at the top right can turn auto-compact on or off and set when it compacts (auto, 200K, 350K, 500K, 1M). Turning it on or off changes that account's Claude Code settings file, so it applies to every Claude session using that file (including ones started on the computer); the menu says which accounts are affected, and the file is backed up first (last 20 kept). The compact point is sent to the session as `/autocompact` and changes that account's current model; if the session is busy, it takes effect once it is idle. If you turn auto-compact off, a full session stops until you compact it yourself.
- **Handoff from your main Claude window** — write a handoff ticket in your main Claude window (desktop app or terminal), let another account, Codex or Gemini pick it up in BridgeCLI, and the conclusion is sent back to the main window (optional, see below).
- **Add or unlink an account** — Sign in and review the prompts yourself. BridgeCLI tests a new Codex or Gemini session and reports Chrome connection problems separately. Unlinking removes the account from BridgeCLI and keeps local sign-ins and chats. Check schedules that use the account before confirming.
- **Switch provider mid-task** — continue a conversation with another account, Codex or Gemini **in the same chat view**: BridgeCLI first lists what differs between the two sides (permission mode, tools), then opens a new session with the earlier chat (older messages may be shortened). Old links open the current chat. The new part continues below a divider line in the same view, and the list shows the two parts as one item.
- **Sections and closing a chat** — New chats default to the current section. Switching accounts keeps that section. Closing the chat stops its earlier sessions too, except those shared with another open chat. You can reopen it from New → History.
- **Jump to latest** — Reopening a chat shows the newest messages. When reading earlier replies, select **↓ Jump to latest** in the lower right to return to the bottom.
- **Two-level menu at the top right of a chat** — every chat has switch provider. Claude chats also have model, thinking depth (`/effort`) and auto-compact (on/off and when). Codex and Gemini chats list the models and thinking depths their CLI reports (if the list can't be read, the menu tells you to pick in the CLI); **Compact manually** sends `/compact`; auto-compact timing is Default, 200K, 350K or 500K (no off), and a change takes effect after you reopen that chat.
- **Pinned messages and links** — pin a message in a chat; links that appeared in a chat are collected under the link button, and you can pin web pages for all chats or for one chat.
- **Main account from any provider** — Settings → Account → Main account picks one account (Claude, Codex or Gemini) that new chats and schedules start on by default; it comes first in the account lists, and in the usage bar when its quota can be shown (config `mainAccountId`).
- **Settings in four groups** — Display, Shortcuts, Account and Other. On a computer the groups are listed on the left; on a phone they are tabs at the top.
- **Share to edit** (off by default) — give someone a link to one page. They point at a part, type what to change, and AI on your computer edits it. [Set it up](#share-to-edit)
- **Report a problem** — Settings → Other → Report a problem: type one sentence and optionally attach a screenshot (pick from the photo library, or paste on a computer). The phone sends it to the computer running BridgeCLI, where it is saved together with a short summary of the server's state at that moment. BridgeCLI does not forward reports to the developer or any outside service.
- **Computer status** (macOS only) — a small CPU pill next to the title. Hover over it (or tap it on a phone) for CPU, GPU, RAM, swap, free disk space, load and battery. When something is nearly full, a **Resolve** button opens a details window: memory pressure (the same level as Activity Monitor), disk, server response time, memory used by each session, and a chart of up to the last 24 hours (recorded while the server is running). You can hide the pill in Settings.
- **CLI version check** — once a day BridgeCLI checks whether Claude Code, Codex or Gemini has a newer version and shows how to update (it never updates by itself). When the installed version changes, it sends one short test message with one account of that CLI, which uses a little of that account's quota, and warns you if no reply comes back. Turn it off with `"versions": { "check": false }` in the config file.
- **Codex titles follow renames** — a Codex session renamed in the CLI shows the new name in the list.
- **Back after a restart** — sessions BridgeCLI had open before the computer restarted are listed as "sleeping" and reopened with the same conversation (automatically one by one, or when you type into one).

## Requirements

- macOS or Linux
- Node.js **18 or newer** (the server uses top‑level `await`, `Object.hasOwn` and `Array.prototype.findLast`; Node 20 LTS recommended). No `npm install` needed — no dependencies.
- `tmux`
- **At least one** of these CLIs, installed and **logged in once** in a normal terminal:
  - Claude Code (`claude`)
  - Codex (`codex`)
  - Gemini via the Antigravity CLI (`agy` by default)

  **Only Codex installed?** That works too: start sessions, type into them, see Codex limits in the usage bar, and, if you also install another supported CLI, switch provider to it. **Handoff from your main window** works only with a Claude main window, so it needs Claude Code. Everything is still Beta.
- Optional: `python3` for the `bin/bridgecli` helper command.
- The other helpers in `bin/` need only `sh` and `node`.

## Install and run

```sh
git clone https://github.com/sam85510/bridgecli.git bridgecli
cd bridgecli
# create config.json (see below), or run with built-in defaults
node server.mjs
```

The server listens on **`http://127.0.0.1:3100`** (local only). Open it on the same computer to check it works.

Once it's installed and working well for you, you're welcome to click ⭐ at the top right of this GitHub page so more people can find it.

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

Other top‑level fields and their defaults (see `DEFAULTS` in `lib/core/runtime.mjs`):

| Field | Default |
|---|---|
| `dataDir` | `~/.bridgecli` |
| `tmux` | `{ "binary": "tmux", "socketName": "bridgecli", "scanSocketPrefixes": ["bridgecli-run-"] }` |
| `claude.accounts` | `[{ "id": "claude", "label": "Claude", "command": "claude", "configDir": null }]` (`configDir` null = `CLAUDE_CONFIG_DIR` or `~/.claude`) |
| `claude.chrome` | `"auto"` — add `--chrome` when Claude in Chrome is installed; `true` always, `false` never |
| `claude.resumeChoice` | `"summary"` — when Claude asks how to resume a long session, pick "Resume from summary"; `"full"` picks the full session, `"off"` leaves it to you |
| `claude.autoRemoteControl` | `false` — `true`: after switching provider, waking a sleeping session, or rejoining after a restart, a Claude session that had Remote Control (`/remote-control`) on gets it turned on again (with `true`, the manager window from `notify.managerTitle` always gets it); nothing is sent if the screen already shows it on |
| `mainAccountId` | `null` — your main account, from any provider (a Claude, Codex or Gemini account id). New chats and schedules start on it by default, it comes first in the account lists (and in the usage bar when its quota can be shown), and handoff tickets are not sent to it. `null` keeps the Claude default (`claude.defaultAccountId`). Settings → Account → Main account in the web app overrides this |
| `codex` | `{ "enabled": "auto", "command": "codex", "home": null }` (`home` null = `CODEX_HOME` or `~/.codex`) |
| `gemini` | `{ "enabled": "auto", "command": "agy", "brainDir": "~/.gemini/antigravity-cli/brain" }` |
| `push` | `{ "enabled": "auto" }` |
| `handoff.tickets` | `{ "format": "markdown-sidecar", "directory": "~/.bridgecli/handoff" }` — see [Handoff](#handoff-from-your-main-claude-window); `null` turns it off |
| `usage` | `{ "sources": [], "auto": true }` — see [Usage bar](#usage-bar) |
| `stt` | `{ "python": null, "model": "nvidia/nemotron-3.5-asr-streaming-0.6b", "language": "zh-CN", "idleMinutes": 10 }` |
| `ui.appName` | `BridgeCLI` |
| `notify.managerTitle` | `""` — see [A manager window](#a-manager-window) |
| `updates` | `{ "check": true, "intervalHours": 12 }` — see [Update checks](#update-checks) |
| `role.repository` | the role machine starter kit on GitHub; `null` hides Settings → Role machine |
| `unify` | `{ "tools": false, "perm": false }` — off. When turned on, copies MCP tools and permission settings from one Claude account (`unify.base`) to your other accounts, Codex and Gemini, keeping a `.bak` of each file it changes |

Codex and Gemini show up automatically when their command is found on `PATH`; set `"enabled": false` to hide them.

### Password

Stop the server with Ctrl+C. Use a text editor to save a new random password on a single line in `~/.bridgecli/password.txt`. Restrict access with `chmod 600 ~/.bridgecli/password.txt`.

Add the following to `config.json` next to `server.mjs`. If the file exists, merge the setting into `auth` and keep your other settings.

```json
{ "auth": { "passwordFile": "~/.bridgecli/password.txt" } }
```

Run `node server.mjs` again. Resolve any password file warnings before connecting your phone.

## Phone access

To add the page to your home screen, receive push notifications and use the microphone, the phone must open it over **HTTPS**. The recommended way is [Tailscale](https://tailscale.com/) on both the computer and the phone. Leave `node server.mjs` running and open another terminal on the computer to run these commands.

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

The [role machine starter kit](https://github.com/sam85510/role-machine-starter) (角色機入門包, Traditional Chinese) gives your Claude sessions emoji titles, auto‑sorted sections, and notes and daily logs that survive closing a window. In BridgeCLI open Settings → Role machine (optional) → Install: it opens a Claude session that explains what will change and installs only after you agree.

### Update checks

Every 12 hours BridgeCLI asks GitHub whether BridgeCLI itself or the role machine kit has a newer version, and shows a bar at the top of the page with how to update:

- BridgeCLI installed with `git clone`: run `git -C <folder> pull`, then restart BridgeCLI.
- Role machine: tell any Claude session 「幫我更新角色機」.

Turn it off in Settings → Check for updates automatically, or with `"updates": { "check": false }`. It only reads the latest commit of the two public repos; none of your files or chats are uploaded.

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

### Share to edit

Let other people change one of your pages by typing what they want. Off by default.

**You need** Claude Code signed in on this computer, and Tailscale connected ([Phone access](#phone-access)). The other person must be on your Tailscale network, or you must have shared this computer with them in Tailscale.

1. Turn on Settings → Other → **Share to edit**.
2. Open a page from **Pages** and press the link button at the top. The link is copied.
3. Send the link. The other person opens it, presses **Edit**, describes the change and presses **Send**. To point at a part, they press **Select** first, then click it.

To stop sharing one page, open it, press **Edit**, then **Turn off link**. Turning off the setting cancels every link you gave out. Turning it back on does not revive them.

**What it can and cannot do**

- Edits use **your** AI quota. A guest can send 20 edits an hour, and all guests together 60. These limits do not apply to you. With several Claude accounts, edits use `claude.defaultAccountId` from the config file, or the first available one if that cannot be used. The Main account setting does not apply.
- Only pages whose HTML file is on this computer, and that do not use Claude storage, can be shared. Other pages open on claude.ai and have no link icon.
- AI works on a temporary copy of that page, with only the Read and Edit tools. The file is replaced only after the edit succeeds and only if nobody changed it meanwhile.
- The previous version is saved in `page-edits` inside the data folder before each edit. The latest edit can be undone unless the file has changed since. Guests can undo each other's edits, but not yours.
- Guests can see the page's last 8 edits, including your own requests and name, even from before you shared it.
- Guests can also open the images, styles and media the page uses. Once a guest has edited the page, files added later are visible only to you. To show them to everyone, publish a new page and share that.
- The change is made to the file on your computer. The same page on claude.ai does not change, and publishing it again from the original chat can overwrite the edits.

**Give links only to people you trust.** Anyone with the link and access to this computer over Tailscale can read and change that page, including adding scripts that run when someone opens it. The page runs in a sandbox, away from BridgeCLI, but it can still show misleading content. Check a page before you publish it elsewhere. Devices with a Tailscale tag have no user identity, so the link does not work on them.

To choose the model, set `"pageShare": { "model": "<model name>" }` in the config file. Without it, the account's own default is used.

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

### Shared Chrome (Playwright extension)

With `"browser": { "shared": { "enabled": true, "profile": "Default" } }` and the [Playwright MCP Bridge](https://chromewebstore.google.com/detail/playwright-mcp-bridge/mmlmfjhmonkocbjadbfplnigmagldckm) extension installed in that Chrome profile, every account (Claude, Codex, Gemini) gets the same `shared-chrome` browser tool. Each account can be turned off in Settings → account login → Shared Chrome.

Chrome asks for approval each time Codex or Gemini connects. The optional **Allow Claude to use Chrome without asking** setting reads the extension token from Chrome and stores it in a private file (`~/.bridgecli/playwright-token` or `browser.shared.tokenFile`) and in Claude’s MCP settings. Turn it off to remove the managed token at the next sync. Older configuration backups may still contain it. Restart running sessions to apply the change.

Trade-off: while it is on, any program running as your user on this computer can drive that Chrome without asking, including sites you are signed in to. That includes every AI session BridgeCLI starts (scheduled or fully automatic ones too) and anyone who can open your BridgeCLI page. Only turn it on on your own computer, and consider a separate Chrome profile with only the sites you want AI to use.

### Handoff from your main Claude window

Take a piece of work out of your main Claude Code window (in the Claude desktop app or a terminal), let another Claude account, Codex or Gemini work on it in BridgeCLI, and get the conclusion back in the main window. Do the setup below first.

1. In the main window, type `/handoff`. Claude writes a handoff ticket (what to do, your own words, what is decided, file paths) and shows where it saved it.
2. In BridgeCLI: **＋ → Handoffs** → pick the ticket → pick who takes it → press **Accept handoff ticket**. A new session opens and reads the ticket. If it stops at a login or "trust this folder" prompt, press **View screen** and answer it.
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

### Rule checkup skill (optional)

`skills/rule-checkup` is a Claude Code skill that measures what your sessions load at start (CLAUDE.md files, rules, plugin and skill descriptions, memory), finds repeated or conflicting rules, oversized files, and plugins or skills you have not used recently (14 days by default), and proposes savings with before/after numbers. It only reads until you approve a specific change; every change is backed up and can be restored. Install with `python3 skills/rule-checkup/scripts/install.py`, then type `/rule-checkup` in a new Claude Code session. Details: [skills/rule-checkup/README.md](../skills/rule-checkup/README.md).

<a id="mac"></a>

## Mac App (v0.5.0 Beta)

Click the BridgeCLI menu bar icon or right-click the notch pill. Accounts follow the order on the web page. The menu shows **remaining** five-hour and weekly quotas. A dash means no reading. The app checks the local server about once a minute. Provider readings can be older. Accounts hidden on the web usage strip still appear in the Mac menu.

The app checks three public sites about every five minutes. Click a service to open its status page, or choose 重新整理額度與狀態 to refresh manually. These requests do not include your accounts, quotas or chats.

- [Claude Code](https://status.claude.com/) and [Codex API](https://status.openai.com/) show the official component status.
- [Vertex Gemini API](https://status.cloud.google.com/) shows ongoing Google Cloud incidents for that product. It does not cover the Antigravity CLI.

These reports do not test your account or login. The menu shows 查詢不到 when it cannot read a report.

The Mac App gives you:

- **one native window** that opens the same web page;
- **a background helper** that keeps the server running;
- **macOS notifications** when a session finishes, waits for you, or hits an error (click one to open that session);
- **a notch pill** (Dynamic Island style) next to the notch that shows the most urgent session, and a waiting count next to the menu bar icon. Hover the pill to expand it: when the permission prompt can be read in full, you can press **Allow / Deny** right from the notch (otherwise only Open is shown, and the screen is checked again before any key is sent), type a reply, or stop a running session. These **really send keys to the CLI**; if you don't want that, turn it off in Settings › 動態島 (Dynamic Island) by unchecking the first box. If menu bar icons from other apps leave too little room, the pill narrows (icon + colour dot + count) or grows only to the left, so it never covers them. The expanded pill has a gear that opens Settings; Settings is also in the Dock icon's right-click menu (設定…), in case the menu bar icon is hidden by the notch. On screens without a notch the pill appears at the top center only if "show on external displays" is on;
- **a Providers section in Settings** that shows whether Claude (each account), Codex and Gemini are installed and signed in, with install instructions or a Sign in button that opens Terminal. Extra Codex and Gemini accounts get their own row; signing one of them in, or "Add account…" (加帳號…), opens the account login page in the main window;
- **permissions granted once** (Full Disk Access, see below) that the CLIs it starts also get.

**Install the web version first** (the steps above) and check that `node server.mjs` works; the App uses the `server.mjs` in the same folder.

**Needs:** macOS 14 or newer, and the Xcode Command Line Tools (`xcode-select --install`; full Xcode also works). `node` and `tmux` should be in `/opt/homebrew/bin`, `/usr/local/bin` or `~/.local/bin`, which the App adds to its `PATH`.

**Build and install**

```sh
cd bridgecli/mac
./test.sh                 # optional: offline tests
./build.sh                # builds mac/build/BridgeCLI.app
mkdir -p ~/Applications
ditto build/BridgeCLI.app ~/Applications/BridgeCLI.app
```

- With an Apple Development certificate in your keychain, `build.sh` signs with it. Without one it uses an ad‑hoc signature, which works on your own Mac, but you have to add the App to Full Disk Access again after every rebuild.
- `build.sh` stores the location of your BridgeCLI folder in the App. If you move the folder, rebuild, or run `defaults write io.github.sam85510.bridgecli serverDirectory /new/path`.
- The App opens `http://127.0.0.1:3100`. If you used `bin/bridgecli-service.mjs install` before, run `node bin/bridgecli-service.mjs uninstall` first, so that the App's helper runs the server.

**First open**

1. Open `~/Applications/BridgeCLI.app`. If macOS says it cannot be opened (this mostly happens when the App was copied from another Mac), Control‑click the App → **Open** → **Open**, or go to **System Settings → Privacy & Security** and press **Open Anyway**.
2. The App registers its background helper. If **System Settings → General → Login Items** shows BridgeCLI switched off, switch it on. The App's Settings page should show the helper as 已啟用 (enabled).
3. **Full Disk Access, once:** in the App's Settings press 打開系統設定 (Open System Settings), drag `BridgeCLI.app` into the **Full Disk Access** list and switch it on. The CLIs started by BridgeCLI then get the same access, so folders such as Downloads or Documents are not blocked. **This is a broad permission:** the App and every CLI it starts can then read protected data on this Mac (Mail, Messages, browser data, backups). Turn it on only on your own trusted computer; skip it if your sessions don't need protected folders. Then do the **take over again** steps below once, so the helper and the server pick up the new permission.

**After updating the App: take over again**

macOS ties permissions to the process that started the server. When the helper restarts (you installed a new build, or it was killed), the running server and CLI `tmux` no longer count as BridgeCLI, and an **orange bar** appears at the top of the App window. Do this once:

1. Wait until no session is in the middle of a task. The sessions are closed and reopened in step 3.
2. In Terminal:

   ```sh
   launchctl kickstart -k "gui/$(id -u)/io.github.sam85510.bridgecli.host"
   tmux -L bridgecli kill-server; tmux -L bridgeweb kill-server
   ```

   (If you set `tmux.socketName` in `config.json`, use that name instead of `bridgecli`.)
3. Wait about 15 seconds. The helper starts the server again. Sessions that were open come back (one every few seconds, or press **Wake** on one).
4. The orange bar goes away, and Settings shows 伺服器 and CLI 主機 as `BridgeCLI（這個 App）`.

The orange bar also shows the first time if the server was started some other way (for example from a terminal); the same steps fix it.

To stop the helper and keep it from registering again: `~/Applications/BridgeCLI.app/Contents/MacOS/BridgeCLI --unregister-host` (`--register-host` undoes it).

<a id="windows"></a>

## Windows via WSL2 (v0.1.0 Beta, not tested yet)

There is no native Windows version. BridgeCLI can run inside WSL2 (Ubuntu) the same way as on Linux, and you open the page in a Windows browser. **These steps have not been tested yet.**

1. In PowerShell as administrator: `wsl --install -d Ubuntu`, then restart and open **Ubuntu**.
2. In Ubuntu:

   ```sh
   sudo apt update
   sudo apt install -y tmux git python3 lsof
   # Node.js 20 or newer, for example with nvm: https://github.com/nvm-sh/nvm
   ```

3. Install the CLIs you want **inside Ubuntu**, following each CLI's own Linux instructions, and log in once in the Ubuntu terminal.
4. Clone into your Linux home folder (not under `/mnt/c`, which is slow), then start the server:

   ```sh
   cd ~
   git clone https://github.com/sam85510/bridgecli.git bridgecli
   cd bridgecli
   node server.mjs
   ```

5. Open `http://127.0.0.1:3100` in a Windows browser. WSL2 forwards `localhost` to Windows by default.

- Phone access: Tailscale for Windows with `tailscale serve --bg --https=443 http://localhost:3100` should work the same way. Not tested.
- Start on login uses `systemd --user`, which needs systemd turned on in WSL (`[boot] systemd=true` in `/etc/wsl.conf`).
- Not available on Windows: the Mac App, the `paraformer` speech worker (needs macOS `afconvert`), and Claude in Chrome detection for a Chrome installed on the Windows side.

## macOS permissions

If the project or your workspaces are inside **Downloads**, **Documents** or **Desktop**, macOS may block access. Allow it in **System Settings → Privacy & Security → Files and Folders** (for Terminal, or for `node` when started by a LaunchAgent).

## Security

- The server only listens on `127.0.0.1`. Reach it from your phone only through a private network such as Tailscale.
- Always set a password (`auth.passwordFile` or the `BRIDGE_PASSWORD` variable). Keep the password file private (`chmod 600`). The login cookie is `Secure`, so password login needs HTTPS.
- Share to edit (off by default) lets people without your password change the pages you give out links to. They get no other access to BridgeCLI. Do not add them to `auth.tailscaleAllowedLogins` or `auth.tailscaleLoginsFile`: those logins get full access. [Details](#share-to-edit)
- Never expose it to the public internet: whoever can open the page can run commands on your computer through the CLIs.

## License

[MIT](../LICENSE)
