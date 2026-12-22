---
name: rule-checkup
description: "Rule checkup / 規則健檢: measure how much your CLAUDE.md files, rules, plugins, skills and memory cost at every session start, find repeated or conflicting rules, oversized files and plugins or skills you have not used lately, then propose savings with before/after numbers. Read-only until the user says yes; every change is backed up and can be restored. Use when the user says \"rule checkup\", \"slim down my CLAUDE.md\", \"my context is too big at startup\", \"which plugins can I turn off\", 「規則健檢」「規則瘦身」「CLAUDE.md 太長」「開工太胖」「還能怎麼省」."
---

# Rule checkup / 規則健檢

Reply in the user's language. 用使用者的語言回覆。

Flow / 流程: **measure → find savings → ask → change only what the user approved → before/after**
**量 → 找可省 → 問使用者 → 說好才動 → 前後對照**

The scripts live in `scripts/` next to this file (usually `~/.claude/skills/rule-checkup/scripts/`; under `$CLAUDE_CONFIG_DIR/skills/` if that is set). Below, `<skill>` means this folder.
程式在這份檔旁邊的 `scripts/`（通常是 `~/.claude/skills/rule-checkup/scripts/`；有設 `CLAUDE_CONFIG_DIR` 就在它底下）。下面的 `<skill>` 指這個資料夾。

## 1. Measure (read-only, no need to ask) / 量（只讀，不用問）

```sh
python3 "<skill>/scripts/measure.py" --project "$PWD"
```

- Options / 選項: `--days 14` (usage window / 看幾天), `--threshold 8000` (chars / 字數門檻), `--memory` (also memory files / 一起看記憶檔), `--scan <folder>` (list long `.md` files in a folder the user names / 使用者指定的資料夾裡太長的 `.md`), `--lang en|zh|both`, `--json`.
- It reads only; it never writes. It may take 1–3 minutes when there is a lot of conversation history. 只讀不寫；對話紀錄多時約 1–3 分鐘。
- If the user pasted `/context`, use those numbers too (system tools, MCP tools, skills, custom agents, memory files). 使用者有貼 `/context` 就一起看。
- Add `--memory` or `--scan` when the user mentions memory or a folder; otherwise keep the report focused. 使用者提到記憶檔或某個資料夾才加 `--memory`、`--scan`。

Report sections / 報告五段:
1. Rule files loaded at start, per section chars and estimated tokens. 開工會載入的規則檔，每段字數、估 token。
2. Repeated / very similar / possibly conflicting sentences (candidates only). 重複、很像、可能打架的句子（只是候選）。
3. Files over the threshold. 超過門檻的檔。
4. Plugins, skills, commands and agents used 0 times in the last N days, with their description size (descriptions are loaded every session). N 天內用了 0 次的外掛、技能、指令、子助手，附說明字數（說明每次開工都會載入）。
5. Memory files (only with `--memory`). 記憶檔（加 `--memory` 才有）。

## 2. Find savings, in this order / 照順序找可省的

1. **Repeated sentences**: keep one, remove the others. Read both places first; similar is not always the same. **重複的句子**：留一處。先讀兩處上下文，像不一定等於一樣。
2. **Conflicting sentences**: never pick a side yourself. Show both and ask which one wins. Many candidates are false alarms (the script only sees "not / never / 不 / 別" on one side); drop those silently. **打架的句子**：不自己選邊，列出兩句問使用者。很多候選是誤報（程式只看到一邊有「不／別」），誤報直接略過。
3. **Long rule files**: move sections that are only needed for specific jobs into a separate file or a skill, and leave a one-line pointer (for example `For releases, read docs/release.md first.`). Do not move rules used every day: people would have to go and look them up. Never change a rule's meaning; move text word for word. **太長的規則檔**：只有特定工作才用到的段落搬去另一個檔或技能，原處留一行指路。天天要用的不搬。規則意思一個字不改，原文照搬。
4. **Unused plugins, skills, commands, agents**: list the 0-use ones with how much they cost. A plugin is turned off with `/plugin` (or `"enabledPlugins": {"name@marketplace": false}` in `settings.json`). A skill, command or agent is turned off by moving its folder or file out of `skills/`, `commands/` or `agents/` (keep it, do not delete). Things used rarely but on purpose (yearly reports, emergencies) stay; ask. 0 uses can also mean a plugin that only adds hooks or an output style, which leaves no trace in the history; check what it does before turning it off. **沒在用的外掛、技能、指令、子助手**：列出用了 0 次的和各佔多少。外掛用 `/plugin` 關（或 `settings.json` 的 `enabledPlugins` 設 `false`）；技能、指令、子助手把檔案搬出那個資料夾（留著，不刪）。很少用但刻意留著的（年度、緊急用）問過再說。0 次也可能是只加鉤子或輸出風格的外掛（紀錄裡看不到），關掉前先確認它做什麼。
5. **Files over the threshold and memory**: propose a slimmed version (keep open items, decisions, paths, numbers; move finished history to an archive file). **超過門檻的檔、記憶檔**：提瘦身版（留還沒做完的、決定、路徑、數字；做完的過程搬到封存檔）。
6. **Other**: auto-compact settings, hooks that inject a lot of text at start. Report only; do not change. **其他**：自動壓縮設定、開工時塞很多字的鉤子。只列，不改。

**Text between installer markers is not yours to slim.** Some tools rewrite their own part of `CLAUDE.md` on every update, for example `<!-- 角色機規則開始 … -->` to `<!-- 角色機規則結束 -->` (role-machine-starter). Changes there come back at the next update. Leave that part as it is; if it is too long, tell the user which optional features they can turn off.
**安裝程式管的段落不要瘦。** 有些工具每次更新都會整段重寫自己在 `CLAUDE.md` 裡的那段，例如「角色機規則開始」到「角色機規則結束」（角色機入門包），瘦了下次更新又會變回來。那段維持原樣；覺得太長，就跟使用者講哪些選裝可以關。

Estimate honestly. Report what can really be saved, not the size of the file. If most of it is needed every day, say so.
估算要老實：報真的省得下來的量，不是檔案大小；大部分天天要用就照實講。

## 3. Ask the user / 問使用者

Give one numbered list. For each item: what changes, about how much it saves (chars / tokens), what it affects, how to undo. Ask the user to reply with the numbers they approve.
列一份編號清單，每項寫：動什麼、大約省多少（字／token）、會影響什麼、怎麼還原。請使用者回要做的編號。

**Do not change any file, setting or plugin until the user says yes to that item.** No reply means no. Approval of one item is not approval of the others.
**使用者對那一項說好之前，不改任何檔案、設定、外掛。** 沒回＝還沒答應；答應一項不等於答應全部。

## 4. After the user says yes / 使用者說好之後

1. **Back up first** — every file you will touch (including `settings.json`): 先備份要動的每一個檔：
   ```sh
   python3 "<skill>/scripts/apply.py" backup ~/.claude/CLAUDE.md ~/.claude/settings.json --yes
   ```
   Backups sit next to the file as `FILE.bak-YYYYMMDD-HHMMSS`. 備份在原檔旁邊，`檔名.bak-年月日-時分秒`。
2. **Slimming or moving text out of a file** (rules, notes, memory): 瘦身或把段落搬出去：
   1. `python3 "<skill>/scripts/apply.py" prepare <file> <workdir>` — use a temporary work folder. 用暫存的工作資料夾。
   2. Write `<workdir>/draft.md` (the new file) and `<workdir>/moved.md` (everything taken out, word for word). For long files you may hand this to a helper agent with `<skill>/prompts/slim-brief.md`. 寫瘦身稿和搬走稿（原文照抄）。很長的檔可以照 `prompts/slim-brief.md` 交給子助手。
   3. Check (read-only): 比對（只讀）：
      ```sh
      python3 "<skill>/scripts/apply.py" check <file> <workdir>/draft.md --moved <workdir>/moved.md --snapshot <workdir>/.snapshot
      ```
      It lists original lines found in neither the draft nor the moved text. Original lines that only have a *similar* line in the draft are listed as pairs (`<` original, `>` draft): **read every pair**, a similar line may be a different rule. It catches lost lines, **not changed meaning** (very short lines are skipped), so it is no guarantee. Fix anything it lists, and spot-check that open items survived. 它會列出瘦身稿和搬走稿都找不到的原文；只是相似的會一對一對列出來（`<` 原文、`>` 瘦身稿），**每一對都要看過**，長得像不代表是同一條規則。抓得到漏行，**抓不到意思被改**（很短的行略過），不是保證。列出來的先補好，再抽查還沒做完的事有沒有留著。
   4. **Show the user the diff before swapping in**, and swap in only after they approve this version: **換上前先給使用者看差異**，他看過說好才換上：
      ```sh
      python3 "<skill>/scripts/apply.py" diff <file> <workdir>/draft.md
      ```
      For a long diff, summarise it and point out every rule whose wording changed. 差異很長就整理重點，但每一條字有改的規則都要點出來。
   5. Swap in: 換上：
      ```sh
      python3 "<skill>/scripts/apply.py" apply <file> <workdir>/draft.md --moved <workdir>/moved.md --archive <archive-file> --snapshot <workdir>/.snapshot --yes
      ```
      It refuses if text would be lost without an archive. Lines added to the file after the snapshot (another session, the user) are kept at the end; a line whose text is already in the snapshot or the draft is skipped, so read the diff again if the file changed in the meantime. The moved text is appended to the archive file. 有原文會不見而且沒給封存檔就不換。快照後別處新加的行會接在最後，快照或瘦身稿裡已經有一樣的字就不再加，所以這段時間檔案有變就再看一次差異；搬走的原文接到封存檔。
      Another round after that: the draft and the snapshot were updated to the new file, so edit the same `draft.md` (read it again first), check, show the diff and apply again. 換上後還要再改一輪：瘦身稿和快照已經更新成換上後的內容，重新讀一次同一份 `draft.md` 再改，一樣先比對、給使用者看差異、再換上。
3. **Moving a section into its own file or skill**: copy it word for word, add a heading saying where it came from, leave a one-line pointer. Afterwards grep for key phrases to make sure nothing important was cut along with it. **把段落搬成獨立檔或技能**：原文照抄，加一行標題寫從哪搬來，原處留一行指路；改完 grep 關鍵字，確認沒被一起刪掉。
4. **Plugins / settings**: back up, then change only the approved entries. **外掛、設定**：先備份，只改答應的那幾項。
5. Run `measure.py` again and show a before/after table (number, item, before, after). Say clearly what was not done and why. Tell the user how to undo. 再量一次，給前後對照表（編號、項目、之前、之後）；沒做到的寫清楚；附還原方法。

## Undo / 還原

```sh
python3 "<skill>/scripts/apply.py" list <file>                    # see backups / 看備份
python3 "<skill>/scripts/apply.py" restore <file> --yes            # newest backup / 最新的備份
python3 "<skill>/scripts/apply.py" restore <file> --at 20260101-093000 --yes
```

Restore backs up the current file first, so it can be undone too. Without `--yes` it only shows what it would do.
還原前會先備份現在的檔，所以還原也能再還原。不加 `--yes` 只顯示會做什麼。

## Common mistakes / 常犯的錯

- Deleting a working phrase together with the text around it (for example dropping the scope words of a rule while shortening it). Grep for it afterwards. 縮短時把規則的適用範圍一起刪掉；改完要 grep。
- Estimating too high. Report actual savings after measuring again. 估太高；以重新量的數字為準。
- Trusting the line check as proof that nothing changed. It only finds lost lines; read the diff. 以為逐行比對過就代表沒改到意思；它只抓漏行，相似的那幾對和 diff 都要看。
- Treating similarity candidates as facts. They are hints; read the context. 把候選當結論；要讀上下文。
- Editing without a backup, or editing items the user did not approve. 沒備份就改、改了沒答應的項目。
- Sending several large files to helper agents at the same time and burning through usage. Do 2–3 at a time. 一次派太多大檔給子助手，額度燒很快；一次 2–3 份。
