# rule-checkup — a Claude Code skill / 規則健檢（Claude Code 技能）

Community project, not affiliated with Anthropic.

社群專案，與 Anthropic 無關。

[English](#english) · [繁體中文](#繁體中文)

## English

### What it does

Every Claude Code session starts by loading your `CLAUDE.md` files, rules, plugin and skill descriptions, and memory. Over time this grows and eats context before you type anything. `rule-checkup` measures it and suggests what to trim:

1. **Rule files** loaded at start (`~/.claude/CLAUDE.md`, `~/.claude/rules/`, the project's `CLAUDE.md` / `CLAUDE.local.md` / `.claude/CLAUDE.md` and those in parent folders, plus `@imports`): characters and estimated tokens per section.
2. **Repeated or conflicting sentences** across those files (candidates; Claude reads the context before suggesting anything).
3. **Files over a threshold** (default 8,000 characters; you can also point it at a folder of notes).
4. **Plugins, skills, commands and agents used 0 times** in the last 14 days, counted from your local conversation history (`~/.claude/projects/*/*.jsonl`; main conversations only, helper-agent transcripts are not counted), with how much description text each one adds to every session.
5. **Memory files** (optional): `~/.claude/projects/*/memory/`, including `MEMORY.md` longer than 200 lines.

Then Claude gives you a numbered list: what to change, how much it saves, what it affects, how to undo. **You pick the numbers. Nothing changes until you say yes.**

If `CLAUDE_CONFIG_DIR` is set, it reads that folder instead of `~/.claude`. Everything runs locally with Python 3 (no packages to install).

### Install

From the BridgeCLI folder (if you do not have it yet: `git clone https://github.com/sam85510/bridgecli && cd bridgecli`):

```sh
python3 skills/rule-checkup/scripts/install.py
```

This copies the skill to `~/.claude/skills/rule-checkup` (or `$CLAUDE_CONFIG_DIR/skills/rule-checkup`). It stops if it is already there; `--force` updates it. The old copy (with `--force` or `--uninstall`) is moved out of the skills folder to `~/.claude/skill-backups/rule-checkup.bak-<date-time>`, not deleted, so Claude Code never loads two copies. `--dest <folder>` installs into another skills folder (for example a project's `.claude/skills`); its backups go to `skill-backups/` next to that folder. An account with its own `CLAUDE_CONFIG_DIR` that does not share `skills` needs its own install.

Manual install: copy `SKILL.md`, `README.md`, `scripts/` and `prompts/` into `~/.claude/skills/rule-checkup/`.

### Use

Open a **new** Claude Code session and type `/rule-checkup`, or say "rule checkup" / "slim down my CLAUDE.md". You can also paste the output of `/context` so Claude sees the full picture.

You can run the measurement yourself too (read-only):

```sh
python3 ~/.claude/skills/rule-checkup/scripts/measure.py --project "$PWD"
# --days 30  --threshold 6000  --memory  --scan ~/notes  --lang en|zh|both  --json
```

### Will it change my files?

**No, not unless you say yes to a specific item.** The measurement only reads. When you approve a change, Claude first backs up every file it will touch, next to the file, as `FILE.bak-YYYYMMDD-HHMMSS`. When text is moved out of a file, a line-by-line check flags original lines that are missing from both the new version and the archive, and lists lines that are only similar so they can be read one by one. It catches lost lines, not changed meaning, and it skips very short lines (under 4 characters), so read the diff before you approve (`apply.py diff <file> <draft>`; Claude shows it to you before swapping in). If lines would be lost and there is no archive file, the swap is refused. Lines that are only similar do not stop the swap, so check each pair. New lines another session added while the draft was being written go to the end of the file; a line whose text is already in the file or the draft is skipped. If another session removed a line that the new version still has, the swap stops and shows you that line (very short lines are not checked here either). If someone else edited the file in the meantime, read the diff once more before you approve.

What it reads stays on your computer, but like anything Claude reads in a session, the report goes to the model you are using.

### Undo

More than one account? First change the first line below to the settings folder of the account you want to restore, for example `D="$HOME/.claude-work"`. Left as is, it uses `CLAUDE_CONFIG_DIR`, or `~/.claude` if that is not set.

```sh
D="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
python3 "$D/skills/rule-checkup/scripts/apply.py" list "$D/CLAUDE.md"
python3 "$D/skills/rule-checkup/scripts/apply.py" restore "$D/CLAUDE.md"
python3 "$D/skills/rule-checkup/scripts/apply.py" restore "$D/CLAUDE.md" --at 20260101-093000
```

`restore` puts back the newest backup (or the one you name). It backs up the current file first, so a restore can be undone too: running `restore` twice without `--at` makes the second one undo the first. Without `--yes` it only shows what it would do: check that the file is the right one, then add `--yes`. A plugin that was turned off can be turned back on with `/plugin`; a skill moved out of `skills/` can be moved back.

### Tests

```sh
python3 skills/rule-checkup/tests/test_rule_checkup.py
```

They build a fake home folder in a temporary directory and check that the real `~/.claude` was not touched.

---

## 繁體中文

### 做什麼

每次開 Claude Code 對話，都會先載入你的 `CLAUDE.md`、規則、外掛和技能的說明、記憶。這些越長越多，還沒打字就先吃掉一塊額度。規則健檢會量出來，再建議可以省哪裡：

1. **開工會載入的規則檔**（`~/.claude/CLAUDE.md`、`~/.claude/rules/`、專案和上層資料夾的 `CLAUDE.md`／`CLAUDE.local.md`／`.claude/CLAUDE.md`，以及 `@匯入` 的檔）：每段字數、估 token。
2. **重複或互相打架的句子**（只是候選，Claude 會先讀上下文再提）。
3. **超過門檻的檔**（預設 8000 字；也可以指定一個筆記資料夾）。
4. **最近 14 天用了 0 次的外掛、技能、指令、子助手**：從這台電腦的對話紀錄（`~/.claude/projects/*/*.jsonl`，只算主對話，子助手的紀錄沒算）算，附上每一個在每次開工時佔多少說明字數。
5. **記憶檔**（選用）：`~/.claude/projects/*/memory/`，`MEMORY.md` 超過 200 行也會提醒。

接著 Claude 給你一份編號清單：動什麼、省多少、影響什麼、怎麼還原。**你回要做的編號；你說好之前什麼都不會改。**

有設 `CLAUDE_CONFIG_DIR` 就讀那個資料夾，不讀 `~/.claude`。全部在本機用 Python 3 跑，不用裝套件。

### 安裝

在 BridgeCLI 資料夾裡打（還沒有的話先 `git clone https://github.com/sam85510/bridgecli && cd bridgecli`）：

```sh
python3 skills/rule-checkup/scripts/install.py
```

會把技能複製到 `~/.claude/skills/rule-checkup`（有設 `CLAUDE_CONFIG_DIR` 就是 `$CLAUDE_CONFIG_DIR/skills/rule-checkup`）。已經裝過會停下來；加 `--force` 更新。舊的那份（`--force`、`--uninstall` 時）會搬到技能資料夾外面的 `~/.claude/skill-backups/rule-checkup.bak-<日期時間>`，不是刪掉，Claude Code 也不會同時載入兩份。`--dest <資料夾>` 裝到別的技能資料夾（例如專案的 `.claude/skills`），備份放在那個資料夾旁邊的 `skill-backups/`。用自己的 `CLAUDE_CONFIG_DIR`、沒共用 `skills` 的帳號，要另外裝一次。

手動裝：把 `SKILL.md`、`README.md`、`scripts/`、`prompts/` 複製到 `~/.claude/skills/rule-checkup/`。

### 怎麼用

開一個**新的** Claude Code 對話，打 `/rule-checkup`，或說「規則健檢」「CLAUDE.md 要瘦身」。也可以把 `/context` 的結果貼給它，看得更完整。

量測也可以自己跑（只讀）：

```sh
python3 ~/.claude/skills/rule-checkup/scripts/measure.py --project "$PWD"
# --days 30  --threshold 6000  --memory  --scan ~/notes  --lang en|zh|both  --json
```

### 會不會改我的檔？

**不會，除非你對某一項說好。** 量測只讀。你答應改某一項時，Claude 會先把要動的每個檔備份在原檔旁邊：`檔名.bak-年月日-時分秒`。把段落搬出檔案時，逐行比對會列出新版和封存檔都找不到的原文，只是相似的也會一對一對列出來給人看。它抓得到漏掉的行，抓不到意思被改，很短的行（不到 4 個字）也不檢查，所以換上前請看過差異（`apply.py diff <檔> <瘦身稿>`；Claude 換上前會先給你看）。有原文會不見又沒給封存檔，就不換上。只是相似的不會擋，每一對都要看過。做瘦身稿的時候，別的對話新加的行會接在檔案最後；檔案或瘦身稿裡已經有一樣的字，就不會再加一次。別的對話刪掉、新版卻還留著的行，會停下來列給你看（很短的行一樣不檢查）。這段時間有別人改過這個檔，換上前請再看一次差異。

讀到的東西留在你的電腦；但跟對話裡 Claude 讀的任何東西一樣，報告會送到你正在用的模型。

### 怎麼還原

有好幾個帳號的，先把下面第一行改成要還原的那個帳號的設定資料夾，例如 `D="$HOME/.claude-work"`。不改的話會用 `CLAUDE_CONFIG_DIR`，沒設就是 `~/.claude`。

```sh
D="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
python3 "$D/skills/rule-checkup/scripts/apply.py" list "$D/CLAUDE.md"
python3 "$D/skills/rule-checkup/scripts/apply.py" restore "$D/CLAUDE.md"
python3 "$D/skills/rule-checkup/scripts/apply.py" restore "$D/CLAUDE.md" --at 20260101-093000
```

`restore` 會換回最新（或你指定時間）的備份；換之前先備份現在的檔，所以還原也能再還原：不指定時間連打兩次 `restore`，第二次會退回第一次的還原。不加 `--yes` 只顯示會做什麼，檔案對了再加 `--yes`。關掉的外掛用 `/plugin` 再打開；搬出 `skills/` 的技能搬回去就好。

### 測試

```sh
python3 skills/rule-checkup/tests/test_rule_checkup.py
```

會在暫存資料夾做一個假的家目錄來跑，並確認真的 `~/.claude` 沒被動到。
