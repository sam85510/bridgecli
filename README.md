# BridgeCLI

Manage the Claude Code, Codex and Gemini (Antigravity) CLI sessions running in `tmux` on your computer — from a web page on your phone.

> The web page comes in English and Traditional Chinese. It follows your browser's language; change it in Settings → Display → Language.

## Versions

Everything here is **Beta**. Expect rough edges, and keep your CLIs' own terminals as a fallback.

| # | Version | Status | Tested so far |
|---|---|---|---|
| 1 | Web (server + phone page) | **v0.9.8 Beta** | Used daily on macOS by the author. Automated tests pass on macOS. The clean-machine install check was last run on v0.9.7 with Claude Code, and on v0.9.5 with only Codex installed. Linux is not tested regularly. |
| 2 | Mac App | **v0.4.3 Beta** | A native window for the web page, a background helper, macOS notifications, a notch pill (Dynamic Island style, switch between sessions left and right) and a Providers section in Settings. Builds from source (with or without an Apple Development certificate) and passes its offline tests. Real-world use is short; after a reboot, the background helper starting the server on its own has not been tested yet. |
| 3 | Windows (WSL2) | **v0.1.0 Beta** | **Not tested yet.** The steps below are the Linux steps run inside WSL2. |

## Features

- **English or Traditional Chinese** — the page, its buttons and its notifications. Chat messages, session titles and names you typed stay as written. Still in Chinese: the Mac App's own windows and system notifications, and the instructions BridgeCLI sends to the AI (for example `繼續`, and the handoff text when you switch provider).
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
- **Switch provider mid-task** — continue a conversation with another account, Codex or Gemini **in the same chat view**: BridgeCLI first lists what differs between the two sides (permission mode, tools), then opens a new session that gets the conversation so far. The new part continues below a divider line in the same view, and the list shows the two parts as one item.
- **Two-level menu at the top right of a chat** — every chat has switch provider. Claude chats also have model, thinking depth (`/effort`) and auto-compact (on/off and when). Codex and Gemini chats list the models and thinking depths their CLI reports (if the list can't be read, the menu tells you to pick in the CLI); **Compact manually** sends `/compact`; auto-compact timing is Default, 200K, 350K or 500K (no off), and a change takes effect after you reopen that chat.
- **Pinned messages and links** — pin a message in a chat; links that appeared in a chat are collected under the link button, and you can pin web pages for all chats or for one chat.
- **Main account from any provider** — Settings → Account → Main account picks one account (Claude, Codex or Gemini) that new chats and schedules start on by default; it comes first in the account lists, and in the usage bar when its quota can be shown (config `mainAccountId`).
- **Settings in four groups** — Display, Shortcuts, Account and Other. On a computer the groups are listed on the left; on a phone they are tabs at the top.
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

## Install & run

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

Other top‑level fields and their defaults (see `DEFAULTS` in `server.mjs`):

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

By default Chrome asks "Allow" every time an AI connects. To stop that, turn on **"Allow AI to use Chrome without asking"** in the same place (also in the web settings inside the Mac App window). BridgeCLI then reads the extension's connection token straight from Chrome's local storage on this computer (you don't copy anything), saves it to a file only you can read (`~/.bridgecli/playwright-token`, or `browser.shared.tokenFile`), and writes it as `PLAYWRIGHT_MCP_EXTENSION_TOKEN` into each account's MCP config (`~/.claude.json` for Claude, `config.toml` for Codex, `mcp_config.json` for Gemini). It re-checks every minute, so regenerating the token in the extension is picked up automatically. Turning it off deletes the token file, and the next check (within a minute) rewrites those configs without it; older `.bak-BridgeCLI` backups of the Codex/Gemini configs may still contain it, so delete them if that matters. BridgeCLI never shows the token on screen or in its logs. Sessions already running need a restart to pick it up. If Chrome has no token yet, let any AI use Chrome once and press Allow, then turn the switch on.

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

`skills/rule-checkup` is a Claude Code skill that measures what your sessions load at start (CLAUDE.md files, rules, plugin and skill descriptions, memory), finds repeated or conflicting rules, oversized files, and plugins or skills you have not used recently (14 days by default), and proposes savings with before/after numbers. It only reads until you approve a specific change; every change is backed up and can be restored. Install with `python3 skills/rule-checkup/scripts/install.py`, then type `/rule-checkup` in a new Claude Code session. Details: [skills/rule-checkup/README.md](skills/rule-checkup/README.md).

## Mac App (v0.4.3 Beta)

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
- Never expose it to the public internet: whoever can open the page can run commands on your computer through the CLIs.

## License

[MIT](LICENSE)

---

## 繁體中文

用手機網頁管理電腦上跑在 `tmux` 裡的 Claude Code、Codex、Gemini（Antigravity）CLI 對話。

> 網頁有繁體中文和英文，照瀏覽器的語言自動選；要換：設定 → 顯示方式 → 語言。

### 版本

全部都是 **Beta**（測試版），可能有沒修到的地方；CLI 自己的終端機留著當備用。

| 編號 | 版本 | 狀態 | 目前測到哪 |
|---|---|---|---|
| 1 | 網頁版（伺服器＋手機網頁） | **v0.9.8 Beta** | 作者每天在 macOS 上用。在 macOS 上自動測試通過。「乾淨電腦安裝」檢查：有裝 Claude Code 的最近一次在 v0.9.7 跑，只裝 Codex 的在 v0.9.5 跑。Linux 沒有固定在測。 |
| 2 | Mac App | **v0.4.3 Beta** | 一個原生視窗開網頁、背景小幫手、macOS 系統通知、瀏海膠囊（動態島，左右切換對話）、設定頁「供應商」。能從原始碼建起來（有沒有 Apple Development 憑證都可以），離線測試通過。實際使用時間還短；重開機後背景小幫手會不會自己把伺服器開起來，還沒測。 |
| 3 | Windows（WSL2） | **v0.1.0 Beta** | **還沒實測。** 下面的步驟是在 WSL2 裡照 Linux 方式裝。 |

### 功能

- **往右滑回清單**：手機上在對話頁任何地方往右滑，就回到對話清單。
- **繁體中文或英文**：網頁、按鈕、通知都有兩種語言。對話內容、對話標題、你自己取的名字照原文，不翻。還是中文的：Mac App 自己的視窗和系統通知，還有 BridgeCLI 送給 AI 的指示（例如「繼續」、換家時的交接文字）。
- **兩種看法**：對話（讀 CLI 自己的對話存檔）和 CLI（直接看 `tmux` 終端機畫面，可按 Esc、Enter、方向鍵、Tab）。
- **開新對話**：選帳號和工作資料夾，在電腦的 `tmux` 裡開一個新對話。
- **接回舊對話**：從歷史紀錄接著做。關掉的對話，輸入框換成一顆「接回這個對話」，打到一半的字會留著。Claude 問要不要從摘要接著做時，可以自動幫你選（設定檔 `claude.resumeChoice`：`summary` 摘要／`full` 完整／`off` 不自動，預設摘要）。
- **建議下一句**：Claude 輸入列出現灰色建議時，輸入框上方多一顆按鈕，點了只填進去、不送出。只支援 Claude。
- **/exit 前先問**：從對話畫面送出一整句 `/exit` 或 `/quit` 前會先問一次，不會不小心關掉對話（在 CLI 畫面直接打不會攔）。
- **多帳號**：設定 → 帳號登入，可以從網頁加另一個 Claude 帳號。預設跟第一個帳號共用記憶、規則、技能（`projects`、`agents`、`commands`、`skills`，有的話再加 `CLAUDE.md`、`settings.json`、`hooks`、`plugins`、`output-styles`、`rules`）；登入資料和額度各自一份。Codex 和 Gemini（Antigravity 的 `agy`）也能加第二、第三個帳號：設定 → 帳號登入 →「加一個帳號」，選 Codex 或 Gemini、取個名字，再按新那一列的**登入**。每個帳號在資料夾（`~/.bridgecli/accounts/<id>`）裡有自己的一份，登入、用量、對話清單各自分開，開新對話和換家都選得到。Codex 帳號用自己的 `CODEX_HOME`，登入走 `codex login --device-auth`（手機也能登）。Gemini 帳號開 `agy` 時把 `HOME` 換成帳號資料夾、登入權杖存成那裡的檔案（`AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`），所以不會動到你第一個 Gemini 存在 macOS 鑰匙圈的登入；帳號資料夾會連回家目錄其他東西，`~/...` 路徑照樣能用。原本第一個 Codex／Gemini 帳號完全不變。
- **排程**：指定時間跑一次、每天或每週，可選權限模式。
- **語音輸入**：可選手機內建語音辨識（Web Speech API），或電腦上的語音模型（選用，見下面）。
- **推播通知**：對話做完、在問你、或在等你允許時跳通知。
- **上傳檔案**：手機傳檔案到電腦（上限 30 MB），在對話裡引用。
- **終端機開的也看得到**：在一般終端機用 `bridgecli-run` 開的對話，手機也看得到。
- **用量條**：頁面上方顯示 Claude 額度（5 小時／每週）和 Codex 額度。點用量圓環，再按「用量明細」。
- **用量明細**：看最近 7、30 或 90 天每天用多少、幾點用最多、各模型和各資料夾占比，還有一整年的熱力圖，可以存成圖片。點某一天、某個時段、某個模型或資料夾，其他圖會跟著篩選。Claude、Codex、Gemini 各看各的（單位不同，不加總）。「很燒的對話」列出用最多的對話，閒著的可以直接按壓縮。沒有標題的對話，查得到時會顯示資料夾名和第一句交代。數字來自各工具存在電腦上的對話紀錄；Gemini 可能比額度頁算的少。
- **額度恢復後自動接續**：對話因為 Claude 或 Codex 額度用完而停下時，BridgeCLI 會在確認額度恢復後，試著送一次「繼續」；對話要還停在原地、內容沒有變動才會送。**預設是開的**，會直接用到你的額度，不會再問。要關：設定 → 顯示方式 → 額度恢復後自動接續。
- **Claude in Chrome**：裝了 Claude in Chrome 擴充，手機開的對話自動帶 `--chrome`。
- **右上角選單設定自動壓縮**：在 Claude 對話右上角的小選單，可以開關自動壓縮、設定什麼時候壓縮（自動、200K、350K、500K、1M）。開關改的是這個帳號的 Claude Code 設定檔，用同一份設定檔的對話（包括電腦上開的）都會一起改；選單上會寫清楚影響哪些帳號，改之前會先備份設定檔（留最近 20 份）。壓縮時機是送 `/autocompact` 給對話，改的是目前這個模型；對話正在跑時，要等它閒下來才會改。關掉自動壓縮後，對話滿了會停住，要自己按壓縮。
- **從主視窗交接**：在主要的 Claude 視窗（桌面 App 或終端機）寫一張交接單，到 BridgeCLI 選別的帳號、Codex 或 Gemini 接手，結論自動傳回主視窗（選用，見下面）。
- **做到一半換家，同一個畫面接著聊**：對話做到一半，換別的帳號、Codex 或 Gemini 接著做。換之前先列出兩邊哪裡不一樣（權限模式、工具），確認後開一個新對話，把到目前為止的內容帶過去。新的那段接在同一個畫面的分隔線下面，清單上兩段算同一列。
- **對話右上角的兩層選單**：每個對話都能換家。Claude 對話還有模型、思考深度（`/effort`）、自動壓縮（開關和時機）。Codex、Gemini 對話列出各自 CLI 回報的模型和思考深度，讀不到清單時會提示「在 CLI 選」；點「手動壓縮」會送出 `/compact`；自動壓縮時機可選預設、200K、350K、500K（沒有「關」），改了要重開那個對話才生效。
- **主帳號哪一家都可以**：設定 → 帳號 → 主帳號，選一個帳號（Claude、Codex、Gemini 都可以），開新對話、排程預設用它，帳號清單排第一（用量列看得到額度的也排第一）（設定檔 `mainAccountId`）。
- **設定分四類**：顯示方式、快速鍵、帳號、其他。電腦版分類在左邊，手機版是上方分頁。
- **回報問題**：設定 → 其他 → 回報問題，打一句話，可以附一張截圖（手機從相簿選，電腦可以直接貼上）。手機會把回報送到跑 BridgeCLI 的那台電腦，存在那裡，並附上當下伺服器狀況的摘要。BridgeCLI 不會把回報轉給開發者或任何外部服務。
- **電腦狀況**（只有 macOS）：標題旁有一顆 CPU 小膠囊，滑過去（手機點一下）看 CPU、GPU、RAM、Swap、硬碟剩多少、Load、電池。有資源快滿時會多一個「處理」按鈕，點開看細節：記憶體壓力（跟「活動監視器」同一個等級）、硬碟、伺服器反應時間、每個對話吃多少記憶體、最近 24 小時曲線（伺服器開著時才有紀錄）。不想看可以在設定關掉。
- **CLI 版本檢查**：每天查一次 Claude Code、Codex、Gemini 有沒有新版，網頁顯示怎麼升（不會自己升）。裝著的版本一變，就用那一家的一個帳號送一句測試，會用到一點點額度，沒回應就提醒你。不想要可以在設定檔寫 `"versions": { "check": false }` 關掉。
- **Codex 改名跟著變**：在 Codex CLI 裡改了對話名字，清單也會換成新名字。
- **釘選訊息和網址**：對話裡的訊息可以釘選；對話裡出現過的網址收在連結鈕裡，網頁可以釘給全部對話或只釘這個對話。
- **重開機後接回**：電腦重開前 BridgeCLI 開著的對話，會標「睡著」留在清單上，用同一段對話接回來（會一個一個自動接回，或打字送出時接回）。

### 需要什麼

- macOS 或 Linux
- Node.js **18 以上**（程式用到 top-level `await`、`Object.hasOwn`、`Array.prototype.findLast`；建議 Node 20 LTS）。不用 `npm install`，沒有相依套件。
- `tmux`
- 下面的 CLI **至少裝一家**，並在一般終端機**登入過一次**：
  - Claude Code（`claude`）
  - Codex（`codex`）
  - Gemini：用 Antigravity CLI（預設指令 `agy`）

  **只裝 Codex 也能用：**開對話、打字、在用量條看 Codex 額度、有另外裝別家時也能換家過去。**從主視窗交接**只支援 Claude 的主視窗，要有 Claude Code 才能用。全部都還是 Beta。
- 選用：`bin/bridgecli` 小指令要 `python3`。
- `bin/` 裡其他小指令只要 `sh` 和 `node`。

### 安裝與啟動

```sh
git clone https://github.com/sam85510/bridgecli.git bridgecli
cd bridgecli
# 照下面寫一份 config.json，或直接用內建預設值
node server.mjs
```

伺服器只聽 **`http://127.0.0.1:3100`**（只限本機）。先在同一台電腦打開確認能用。

裝好、用得順手的話，歡迎在這個 GitHub 頁面右上角按顆 ⭐，讓更多人找得到。

#### 設定檔

- 預設讀 `server.mjs` 旁邊的 `config.json`；沒有這個檔就用內建預設值。
- 設 `BRIDGE_CONFIG=/path/to/config.json` 可改讀別的檔（檔案一定要存在）。
- `BRIDGE_PORT` 可蓋過 `server.port`；`BRIDGE_PASSWORD` 是預設的密碼環境變數（`auth.passwordEnv`）。
- 路徑可用 `~/` 開頭；相對路徑以 `server.mjs` 所在資料夾為準。
- 執行時的資料（標題、釘選、排程、上傳檔、推播金鑰）放在 `dataDir`，預設 `~/.bridgecli`。
- 「加帳號」會把新帳號寫回設定檔，設定檔要可以寫。

最小的 `config.json` 範例和其他欄位預設值，見上面英文段的程式碼區塊和表格（欄位名稱相同）。

Codex、Gemini 的指令在 `PATH` 找得到就自動出現；設 `"enabled": false` 可隱藏。

| 設定 | 預設 | 說明 |
|---|---|---|
| `claude.autoRemoteControl` | `false` | 設 `true`：換家、叫醒、重開後接回的 Claude 對話，原本開著遠端控制（`/remote-control`）的會自動再打開一次；設 `true` 時，管理視窗（`notify.managerTitle`）不管原本有沒有開都會打開；畫面上已經開著就不送 |
| `mainAccountId` | `null` | 主帳號，哪一家都可以（Claude、Codex、Gemini 的帳號代號）：開新對話、排程預設用它，帳號清單排第一（用量列看得到額度的也排第一），交接單不派給它。`null`＝照舊用 Claude 預設帳號（`claude.defaultAccountId`）。網頁「設定 → 帳號 → 主帳號」選的優先 |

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

[角色機入門包](https://github.com/sam85510/role-machine-starter)讓 Claude 換視窗也不失憶：視窗標題有 emoji 和號碼、自動分區、開工讀筆記、收工記日誌。在 BridgeCLI 的「設定 → 角色機（選裝）→ 幫我裝」，會開一個 Claude 對話，先講會改什麼，你說好才裝。

#### 自動檢查更新

BridgeCLI 每 12 小時到 GitHub 看一次 BridgeCLI 和角色機入門包有沒有新版，有的話頁面上方會出現一條提示，寫怎麼更新：

- 用 `git clone` 裝的 BridgeCLI：跑 `git -C <資料夾> pull`，再重開 BridgeCLI。
- 角色機：在任一個 Claude 對話打「幫我更新角色機」。

不想檢查，到「設定 → 自動檢查更新」關掉，或在設定檔寫 `"updates": { "check": false }`。只讀這兩個公開專案的最新版本，不會上傳你的檔案或對話。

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

#### 共用 Chrome（Playwright 擴充）

設定檔寫 `"browser": { "shared": { "enabled": true, "profile": "Default" } }`，並在那個 Chrome 使用者設定檔（人員）裝 [Playwright MCP Bridge](https://chromewebstore.google.com/detail/playwright-mcp-bridge/mmlmfjhmonkocbjadbfplnigmagldckm) 擴充，每個帳號（Claude、Codex、Gemini）都會接上同一個 `shared-chrome` 瀏覽器工具。不要的帳號可以在 設定 → 帳號登入 → 共用 Chrome 個別關掉。

預設每次 AI 連 Chrome，Chrome 都會跳「允許」。不想一直按，就在同一個地方（Mac App 視窗裡的網頁設定也有）打開 **「讓 AI 用 Chrome 不再每次問」**：BridgeCLI 會自己從這台電腦 Chrome 的本機儲存讀出擴充的連線碼（你不用複製任何東西），存成只有你讀得到的檔（`~/.bridgecli/playwright-token`，或設定檔的 `browser.shared.tokenFile`），再用 `PLAYWRIGHT_MCP_EXTENSION_TOKEN` 寫進每個帳號的工具設定檔（Claude 的 `~/.claude.json`、Codex 的 `config.toml`、Gemini 的 `mcp_config.json`）。每分鐘會再對一次，在擴充裡重新產生連線碼也會自動跟上；關掉會刪掉這個檔，下一次檢查（一分鐘內）也會把那些設定檔裡的連線碼拿掉；Codex、Gemini 設定檔之前留下的 `.bak-BridgeCLI` 備份裡可能還有，介意的話自己刪掉。BridgeCLI 不會把連線碼顯示在畫面上或寫進它的紀錄。已經開著的對話要重開才吃得到。Chrome 裡如果還沒有連線碼，先讓任一個 AI 用一次 Chrome、按一次「允許」，再打開這個開關。

代價：打開的期間，這台電腦上用你帳號跑的程式，都能不經詢問操作這個 Chrome，包括已經登入的網站；BridgeCLI 開的每個 AI 對話（包括排程、全自動的）和打得開你 BridgeCLI 網頁的人也一樣。只在自己的電腦打開，也可以另外開一個只登入想讓 AI 用的網站的 Chrome 使用者設定檔。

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

#### 規則健檢技能（選裝）

`skills/rule-checkup` 是一個 Claude Code 技能：量出每次開工會載入多少東西（CLAUDE.md、規則、外掛和技能說明、記憶），找出重複或互相打架的規則、太長的檔、最近沒用到的外掛和技能（預設 14 天），再列出可以省多少、前後對照。你對某一項說好之前只讀不改；每次修改都會先備份，可以還原。安裝：`python3 skills/rule-checkup/scripts/install.py`，開新的 Claude Code 對話打 `/rule-checkup`。說明：[skills/rule-checkup/README.md](skills/rule-checkup/README.md)。

### Mac App（v0.4.3 Beta）

Mac App 有這幾樣：

- **一個原生視窗**，開的是同一個網頁；
- **背景小幫手**，讓伺服器一直開著；
- **macOS 系統通知**：對話做完、在等你、出錯時跳通知，點了直接打開那個對話；
- **動態島（瀏海膠囊）**：貼在瀏海兩側，顯示最急的一個對話；選單列圖示旁也有等你數。滑過去會展開，權限詢問讀得完整時，**能從瀏海直接按「允許／拒絕」**（讀不完整只給「打開對話」；送鍵前會再比對一次畫面）、打字回覆、停止在跑的對話，**會真的送鍵給 CLI**；不想要可以在設定頁「動態島」關掉；選單列右邊別的 App 圖示太多時，膠囊會自己收窄（只留記號、顏色點、件數），或只往左邊長，不會蓋住那些圖示；膠囊展開後有齒輪可以開設定，Dock 圖示按右鍵也有「設定…」，選單列圖示被瀏海擋住時也找得到；沒有瀏海的螢幕，要勾「外接螢幕也顯示」才會出現在上方中間；
- **設定頁「供應商」**：看 Claude（每個帳號）、Codex、Gemini 有沒有裝、有沒有登入；沒裝給安裝說明，沒登入按「登入」會打開終端機跑登入指令。Codex、Gemini 多加的帳號一個帳號一列，按那一列的「登入」或「加帳號…」會打開主視窗的帳號登入頁；
- **權限授權一次**（完整磁碟取用，見下面），它開的 CLI 也一起拿到。

**要先裝好網頁版**（上面的步驟），確認 `node server.mjs` 能跑；App 用的是同一個資料夾裡的 `server.mjs`。

**需要：** macOS 14 以上，和 Xcode Command Line Tools（終端機打 `xcode-select --install`；有完整 Xcode 也可以）。`node`、`tmux` 要在 `/opt/homebrew/bin`、`/usr/local/bin` 或 `~/.local/bin`，App 會把這幾個加進 `PATH`。

**建起來、裝好**

```sh
cd bridgecli/mac
./test.sh                 # 選用：離線測試
./build.sh                # 建出 mac/build/BridgeCLI.app
mkdir -p ~/Applications
ditto build/BridgeCLI.app ~/Applications/BridgeCLI.app
```

- 鑰匙圈裡有 Apple Development 憑證，`build.sh` 就用它簽；沒有就改用 ad-hoc 簽名，在自己的 Mac 上能用，但每次重建後都要重新把 App 加進「完整磁碟取用」。
- `build.sh` 會把 BridgeCLI 資料夾的位置記進 App。資料夾搬走了，就重建一次，或打 `defaults write io.github.sam85510.bridgecli serverDirectory /新的路徑`。
- App 開的是 `http://127.0.0.1:3100`。以前用過 `bin/bridgecli-service.mjs install` 的，先跑 `node bin/bridgecli-service.mjs uninstall`，讓 App 的小幫手來開伺服器。

**第一次打開**

1. 打開 `~/Applications/BridgeCLI.app`。如果 macOS 說無法打開（多半是從別台 Mac 複製過來的 App 才會這樣）：按住 Control 點 App → **打開** → **打開**；或到 **系統設定 → 隱私權與安全性**，按 **仍要打開**（舊版 macOS 叫「強制打開」）。
2. App 會登記背景小幫手。**系統設定 → 一般 → 登入項目** 裡 BridgeCLI 如果是關的，打開它。App 的設定頁要顯示背景小幫手「已啟用」。
3. **完整磁碟取用（一次就好）：** 在 App 的設定頁按「打開系統設定」，把 `BridgeCLI.app` 拖進 **完整磁碟取用** 清單、打開開關。之後 BridgeCLI 開的 CLI 也有同樣的權限，下載項目、文件這些資料夾就不會被擋。**這個權限很大：**App 和它開的每個 CLI 都能讀這台 Mac 受保護的資料（郵件、訊息、瀏覽器資料、備份）。只在自己信任的電腦上開；對話用不到受保護的資料夾就先不開。打開後照下面「重新接手」做一次，小幫手和伺服器才會拿到新的權限。

**更新 App 後：重新接手**

macOS 把權限算在「開伺服器的那個程式」頭上。小幫手重開後（裝了新版 App，或它被關掉），正在跑的伺服器和放 CLI 的 `tmux` 就不算 BridgeCLI 的了，App 視窗最上面會出現 **橘色提醒**。照下面做一次：

1. 等到沒有對話正在做事。第 3 步會把對話關掉再接回來。
2. 在終端機打：

   ```sh
   launchctl kickstart -k "gui/$(id -u)/io.github.sam85510.bridgecli.host"
   tmux -L bridgecli kill-server; tmux -L bridgeweb kill-server
   ```

   （`config.json` 有改 `tmux.socketName` 的，把 `bridgecli` 換成你設的名字。）
3. 等約 15 秒，小幫手會重新開伺服器。原本開著的對話會接回來（每隔幾秒接回一個，或在那個對話按「叫醒」）。
4. 橘色提醒消失，設定頁的「伺服器」和「CLI 主機」都寫 `BridgeCLI（這個 App）`。

伺服器是用別的方法開的（例如從終端機），第一次打開 App 也會看到橘色提醒，照同樣步驟做就好。

不要小幫手、也不要它再自動登記：`~/Applications/BridgeCLI.app/Contents/MacOS/BridgeCLI --unregister-host`（改回來用 `--register-host`）。

### Windows：用 WSL2（v0.1.0 Beta，還沒實測）

沒有 Windows 原生版。可以在 WSL2（Ubuntu）裡照 Linux 的方式跑 BridgeCLI，再用 Windows 的瀏覽器打開網頁。**這些步驟還沒實際測過。**

1. 用系統管理員身分開 PowerShell，打 `wsl --install -d Ubuntu`，重開機後打開 **Ubuntu**。
2. 在 Ubuntu 裡：

   ```sh
   sudo apt update
   sudo apt install -y tmux git python3 lsof
   # 再裝 Node.js 20 以上，例如用 nvm：https://github.com/nvm-sh/nvm
   ```

3. 要用的 CLI **裝在 Ubuntu 裡**（照各家 CLI 的 Linux 安裝說明），在 Ubuntu 終端機登入一次。
4. clone 到 Linux 的家目錄（不要放 `/mnt/c` 底下，會很慢），再開伺服器：

   ```sh
   cd ~
   git clone https://github.com/sam85510/bridgecli.git bridgecli
   cd bridgecli
   node server.mjs
   ```

5. 用 Windows 的瀏覽器打開 `http://127.0.0.1:3100`。WSL2 預設會把 `localhost` 轉給 Windows。

- 手機連線：Windows 版 Tailscale 用 `tailscale serve --bg --https=443 http://localhost:3100` 應該一樣能用，還沒測。
- 開機自動啟動用的是 `systemd --user`，WSL 要先打開 systemd（在 `/etc/wsl.conf` 寫 `[boot] systemd=true`）。
- Windows 上沒有的：Mac App、`paraformer` 語音模型（要 macOS 的 `afconvert`）、偵測裝在 Windows 那邊的 Chrome 給 Claude in Chrome 用。

### macOS 權限

專案或工作資料夾放在 **下載項目**、**文件**、**桌面** 底下時，macOS 可能擋住讀取。到 **系統設定 → 隱私權與安全性 → 檔案與資料夾** 允許終端機（或用 LaunchAgent 啟動時允許 `node`）。

### 安全

- 伺服器只聽 `127.0.0.1`。手機只透過 Tailscale 這類私人網路連進來。
- 一定要設密碼（`auth.passwordFile` 或 `BRIDGE_PASSWORD` 環境變數），密碼檔權限設 `chmod 600`。登入 cookie 有 `Secure`，密碼登入要 HTTPS。
- 不要公開到網路：打得開這個網頁的人，就能透過 CLI 在你的電腦上跑指令。

### 授權

[MIT](LICENSE)：可以自由使用、修改、散布，保留著作權聲明即可。
