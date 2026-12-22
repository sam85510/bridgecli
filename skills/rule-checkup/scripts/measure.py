#!/usr/bin/env python3
"""rule-checkup / 規則健檢 — measure what Claude Code loads at session start.

READ-ONLY: this script never writes, moves or deletes any file.
只讀：這支程式不寫、不搬、不刪任何檔案。

Usage / 用法:
  python3 measure.py [--days 14] [--threshold 8000] [--project DIR]
                     [--memory] [--scan DIR ...] [--lang en|zh|both] [--json]

Reads / 會讀:
  - $CLAUDE_CONFIG_DIR (or ~/.claude): CLAUDE.md, rules/*.md, settings.json,
    skills/, commands/, agents/, plugins/installed_plugins.json,
    projects/*/*.jsonl (usage in the last N days), projects/*/memory/ (--memory)
  - the project folder and its parents: CLAUDE.md, CLAUDE.local.md,
    .claude/CLAUDE.md, .claude/rules/*.md, .claude/skills/, .claude/settings*.json
"""
import argparse
import datetime as _dt
import difflib
import glob
import json
import os
import re
import sys
import time

# ---------------------------------------------------------------- language

MSG = {
    "title": ("Rule checkup report (read-only)", "規則健檢報告（只讀）"),
    "config": ("Config folder", "設定資料夾"),
    "project": ("Project folder", "專案資料夾"),
    "s1": ("1. Rule files loaded at session start", "1. 開工會載入的規則檔"),
    "s2": ("2. Repeated or conflicting sentences (candidates, check by hand)",
           "2. 重複或互相打架的句子（候選，要人看過才算）"),
    "s3": ("3. Files over the threshold", "3. 超過門檻的檔"),
    "s4": ("4. Plugins, skills, commands and agents not used in the last {d} days",
           "4. 最近 {d} 天沒用到的外掛、技能、指令、子助手"),
    "s5": ("5. Memory files (optional)", "5. 記憶檔（選用）"),
    "none_found": ("(none found)", "（沒找到）"),
    "nothing": ("none", "沒有"),
    "total": ("Total", "合計"),
    "on_demand": ("only for matching files", "碰到符合的檔才載入"),
    "total_on_demand": ("Not in the total: rules that load only for matching files (they set `paths:`)",
                        "沒算進合計：碰到符合的檔才載入的規則（有寫 `paths:`）"),
    "chars": ("chars", "字"),
    "tok": ("~tokens", "估 token"),
    "lines": ("lines", "行"),
    "dup": ("Repeated", "重複"),
    "near": ("Very similar", "很像"),
    "conflict": ("May conflict (one says no/never, the other does not)",
                 "可能打架（一句有「不／別／禁止」，另一句沒有）"),
    "truncated": ("showing first {n}", "只列前 {n} 筆"),
    "over": ("over {t} chars", "超過 {t} 字"),
    "unused": ("Used 0 times", "用了 0 次"),
    "used": ("Used", "有用到"),
    "kind_plugin": ("plugin", "外掛"),
    "kind_skill": ("skill", "技能"),
    "kind_command": ("command", "指令"),
    "kind_agent": ("agent", "子助手"),
    "desc": ("description chars (loaded every session)", "說明字數（每次開工都載入）"),
    "scanned": ("Scanned {n} conversation files from the last {d} days ({mb} MB)",
                "看了最近 {d} 天 {n} 份對話紀錄（{mb} MB）"),
    "no_history": ("No conversation history found for this period, so usage counts are unknown.",
                   "這段時間找不到對話紀錄，用量不明。"),
    "mem_off": ("Skipped. Add --memory to include memory files.",
                "沒看。加 --memory 才會看記憶檔。"),
    "mem_200": ("MEMORY.md has {n} lines; usually only the first 200 are loaded",
                "MEMORY.md 有 {n} 行；通常只會載入前 200 行"),
    "mem_cols": ("MEMORY.md (loaded at start) | all memory files (read when needed), count | folder; (xN) = shared by N projects",
                 "MEMORY.md（開工載入）｜全部記憶檔（用到才讀）、檔數｜資料夾；(xN)＝N 個專案共用"),
    "cannot_count": ("Cannot tell from history (adds only hooks, panels or a status line)",
                     "從紀錄看不出有沒有在用（只加鉤子、面板或狀態列）"),
    "imports": ("imported by @", "被 @ 匯入"),
    "est_note": ("Token numbers are estimates (CJK ~1 token per char, other text ~4 chars per token).",
                 "token 是估的（中日韓文約 1 字 1 token，其他約 4 個字元 1 token）。"),
    "disabled_note": ("Only enabled plugins are listed; disabled ones cost nothing.",
                      "只列有開的外掛；關掉的不佔開工額度。"),
}


def pick_lang(arg):
    if arg in ("en", "zh", "both"):
        return arg
    loc = (os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or "")
    if loc.lower().startswith("zh"):
        return "zh"
    if loc.lower().startswith("en"):
        return "en"
    return "both"


LANG = "both"


def T(key, **kw):
    en, zh = MSG[key]
    en, zh = en.format(**kw), zh.format(**kw)
    if LANG == "en":
        return en
    if LANG == "zh":
        return zh
    if key in ("chars", "tok", "lines") or key.startswith("kind_"):
        return en + "/" + zh  # short labels inside table rows
    return en + " / " + zh


# ---------------------------------------------------------------- helpers

CJK = re.compile(r"[　-〿㐀-䶿一-鿿豈-﫿＀-￯぀-ヿ가-힯]")


def est_tokens(text):
    cjk = len(CJK.findall(text))
    return cjk + max(0, len(text) - cjk) // 4


def read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return None


def config_dir():
    env = os.environ.get("CLAUDE_CONFIG_DIR")
    return os.path.abspath(os.path.expanduser(env)) if env else os.path.join(os.path.expanduser("~"), ".claude")


def short(path):
    home = os.path.expanduser("~")
    return "~" + path[len(home):] if path.startswith(home + os.sep) else path


def sections(text):
    """Split markdown at level 1-2 headings."""
    parts, cur, head = [], [], "(top)"
    in_code = False
    for line in text.split("\n"):
        if line.lstrip().startswith("```"):
            in_code = not in_code
        if not in_code and re.match(r"^#{1,2}\s", line):
            if cur and "".join(cur).strip():
                parts.append((head, "\n".join(cur)))
            head, cur = line.strip("# ").strip()[:40] or "(untitled)", [line]
        else:
            cur.append(line)
    if cur and "".join(cur).strip():
        parts.append((head, "\n".join(cur)))
    return parts


IMPORT_RE = re.compile(r"(?:^|\s)@((?:~|\.{1,2})?/?[\w./\-\u0080-￿]+\.md)\b")


def find_imports(text, base):
    out, in_code = [], False
    for line in text.split("\n"):
        if line.lstrip().startswith("```"):
            in_code = not in_code
            continue
        if in_code:
            continue
        for m in IMPORT_RE.finditer(line):
            p = m.group(1)
            p = os.path.expanduser(p) if p.startswith("~") else (p if os.path.isabs(p) else os.path.join(base, p))
            out.append(os.path.normpath(p))
    return out


def rule_files(cfg, project):
    """Return [(path, label, on_demand)] in load order, with @imports up to depth 3.
    on_demand: a rule with `paths:` loads only when Claude works with matching files; what it imports does too."""
    found, seen = [], {}

    def add(path, label, depth=0, on_demand=False):
        real = os.path.realpath(path)
        if not os.path.isfile(path):
            return
        text = read(path) or ""
        on_demand = on_demand or (label in ("user rules", "project rules") and "paths" in frontmatter(text))
        if real in seen:
            if on_demand or not found[seen[real]][2]:
                return
            found[seen[real]] = (path, label, False)  # also loaded at start from somewhere else: counts as start
        else:
            seen[real] = len(found)
            found.append((path, label, on_demand))
        if depth < 3:
            for imp in find_imports(text, os.path.dirname(path)):
                add(imp, T("imports") + " " + short(path), depth + 1, on_demand)

    add(os.path.join(cfg, "CLAUDE.md"), "user")
    for p in sorted(glob.glob(os.path.join(cfg, "rules", "**", "*.md"), recursive=True)):
        add(p, "user rules")
    # project: from filesystem root down to the project folder
    chain, d = [], os.path.abspath(project)
    while True:
        chain.append(d)
        parent = os.path.dirname(d)
        if parent == d:
            break
        d = parent
    for d in reversed(chain):
        if os.path.realpath(os.path.join(d, ".claude")) == os.path.realpath(cfg):
            # the user config folder itself (e.g. project == home): already counted
            for name in ("CLAUDE.md", "CLAUDE.local.md"):
                add(os.path.join(d, name), "project")
            continue
        for name in ("CLAUDE.md", "CLAUDE.local.md", os.path.join(".claude", "CLAUDE.md")):
            add(os.path.join(d, name), "project")
        for p in sorted(glob.glob(os.path.join(d, ".claude", "rules", "**", "*.md"), recursive=True)):
            add(p, "project rules")
    return found


# ---------------------------------------------------------------- 2. duplicates

NEG = re.compile(r"(不|別|别|勿|禁|沒有|没有|\bnot\b|\bnever\b|\bdon'?t\b|\bdo not\b|\bavoid\b|\bno\b|\bmustn'?t\b)", re.I)
PUNCT = re.compile(r"[\s\W_]+", re.U)


def units(path, text):
    out, in_code = [], False
    for i, line in enumerate(text.split("\n"), 1):
        if line.lstrip().startswith("```"):
            in_code = not in_code
            continue
        if in_code or re.match(r"^\s*#", line) or re.match(r"^\s*\|?[-:| ]+\|?\s*$", line):
            continue
        body = re.sub(r"^\s*(?:[-*>]|\d+[.)、]|[⑴-⒇])\s*", "", line).strip()
        for piece in re.split(r"(?<=[。！？；!?;])|(?<=\.)\s+", body):
            piece = piece.strip()
            # paths and `code` make unrelated sentences look alike; compare the words only
            norm = PUNCT.sub("", re.sub(r"`[^`]*`|\S*/\S*", "", piece)).lower()
            if len(norm) >= 10:
                out.append({"file": path, "line": i, "text": piece, "norm": norm})
    return out


def find_dupes(all_units, limit):
    exact, near, conflict = [], [], []
    by_norm = {}
    for u in all_units:
        by_norm.setdefault(u["norm"], []).append(u)
    for norm, us in by_norm.items():
        if len(us) > 1:
            exact.append(us)
    uniq = [us[0] for us in by_norm.values()]
    cap = 4000
    if len(uniq) > cap:
        uniq = sorted(uniq, key=lambda u: -len(u["norm"]))[:cap]
    # bigram index to only compare sentences that share something
    def grams(s):
        return {s[i:i + 2] for i in range(len(s) - 1)}
    g = [grams(u["norm"]) for u in uniq]
    index = {}
    for i, gs in enumerate(g):
        for x in gs:
            index.setdefault(x, []).append(i)
    for i, u in enumerate(uniq):
        counts = {}
        for x in g[i]:
            lst = index[x]
            if len(lst) > 300:  # very common pair of chars, not informative
                continue
            for j in lst:
                if j > i:
                    counts[j] = counts.get(j, 0) + 1
        for j, c in counts.items():
            if c < 0.4 * min(len(g[i]), len(g[j])):
                continue
            a, b = u["norm"], uniq[j]["norm"]
            sm = difflib.SequenceMatcher(None, a, b, autojunk=False)
            if sm.quick_ratio() < 0.55:
                continue
            r = sm.ratio()
            na, nb = bool(NEG.search(u["text"])), bool(NEG.search(uniq[j]["text"]))
            if r >= 0.8 and na == nb:
                near.append((r, u, uniq[j]))
            elif r >= 0.55 and na != nb:
                conflict.append((r, u, uniq[j]))
    near.sort(key=lambda x: -x[0])
    conflict.sort(key=lambda x: -x[0])
    return exact[:limit], near[:limit], conflict[:limit], (len(exact), len(near), len(conflict))


# ---------------------------------------------------------------- 4. usage

def frontmatter(text):
    m = re.match(r"^---\s*\n(.*?)\n---", text or "", re.S)
    meta = {}
    if m:
        cur = None
        for line in m.group(1).split("\n"):
            mm = re.match(r"^([A-Za-z_-]+):\s*(.*)$", line)
            if mm:
                cur = mm.group(1)
                v = mm.group(2).strip()
                meta[cur] = "" if re.match(r"^[>|][+-]?$", v) else v.strip("\"'")
            elif cur and line.startswith((" ", "\t")):
                meta[cur] = (meta[cur] + " " + line.strip()).strip()
    return meta


def inventory(cfg, project):
    items = []  # dict(kind, name, where, desc)

    def skills_in(folder, where, prefix=""):
        for p in sorted(glob.glob(os.path.join(folder, "*", "SKILL.md"))):
            meta = frontmatter(read(p))
            name = meta.get("name") or os.path.basename(os.path.dirname(p))
            items.append({"kind": "skill", "name": prefix + name, "where": where,
                          "desc": len(meta.get("description", ""))})

    def md_in(folder, kind, where, prefix=""):
        for p in sorted(glob.glob(os.path.join(folder, "*.md"))):
            meta = frontmatter(read(p))
            name = meta.get("name") if kind == "agent" and meta.get("name") else os.path.splitext(os.path.basename(p))[0]
            items.append({"kind": kind, "name": prefix + name, "where": where,
                          "desc": len(meta.get("description", ""))})

    skills_in(os.path.join(cfg, "skills"), "user")
    md_in(os.path.join(cfg, "commands"), "command", "user")
    md_in(os.path.join(cfg, "agents"), "agent", "user")
    proj_claude = os.path.join(os.path.abspath(project), ".claude")
    if os.path.realpath(proj_claude) != os.path.realpath(cfg):
        skills_in(os.path.join(proj_claude, "skills"), "project")
        md_in(os.path.join(proj_claude, "commands"), "command", "project")
        md_in(os.path.join(proj_claude, "agents"), "agent", "project")

    enabled = {}
    for sp in (os.path.join(cfg, "settings.json"), os.path.join(proj_claude, "settings.json"),
               os.path.join(proj_claude, "settings.local.json")):
        try:
            with open(sp, encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError):
            continue
        plugins = data.get("enabledPlugins") if isinstance(data, dict) else None
        for k, v in (plugins if isinstance(plugins, dict) else {}).items():
            enabled[k] = bool(v)  # later files override earlier ones
    installed = {}
    try:
        with open(os.path.join(cfg, "plugins", "installed_plugins.json"), encoding="utf-8") as f:
            ip = json.load(f).get("plugins", {})
        for k, v in ip.items():
            entries = v if isinstance(v, list) else [v]
            for e in entries:
                if isinstance(e, dict) and e.get("installPath"):
                    installed[k] = e["installPath"]
    except (OSError, ValueError, AttributeError):
        pass
    for key, on in sorted(enabled.items()):
        if not on:
            continue
        name = key.split("@")[0]
        desc = 0
        path = installed.get(key)
        countable = True
        if path and os.path.isdir(path):
            parts = glob.glob(os.path.join(path, "skills", "*", "SKILL.md")) + glob.glob(os.path.join(path, "commands", "*.md")) + glob.glob(os.path.join(path, "agents", "*.md"))
            for p in parts:
                desc += len(frontmatter(read(p)).get("description", ""))
            has_mcp = os.path.isfile(os.path.join(path, ".mcp.json")) or "mcpServers" in (read(os.path.join(path, ".claude-plugin", "plugin.json")) or "")
            # a plugin that only adds hooks, panels or a status line leaves no trace in the history
            countable = bool(parts) or has_mcp
        items.append({"kind": "plugin", "name": name, "where": key, "desc": desc, "countable": countable})
    return items


# other keys (for example "args") may come before "skill": step over them
RX_SKILL = re.compile(rb'"name"\s*:\s*"Skill"\s*,\s*"input"\s*:\s*\{\s*'
                      rb'(?:"(?!skill")(?:[^"\\]|\\.)*"\s*:\s*(?:"(?:[^"\\]|\\.)*"|[^"{}\[\],]+)\s*,\s*)*'
                      rb'"skill"\s*:\s*"([^"]+)"')
RX_CMD = re.compile(rb"<command-name>/?([^<\s]+)\s*</command-name>")
RX_AGENT = re.compile(rb'"subagent_type"\s*:\s*"([^"]+)"')
RX_MCP = re.compile(rb'"name"\s*:\s*"mcp__plugin_([^"]+)"')
RX_TS = re.compile(rb'"timestamp"\s*:\s*"([0-9T:.\-]+)')


def count_usage(cfg, days):
    cutoff = time.time() - days * 86400
    cutoff_iso = _dt.datetime.fromtimestamp(cutoff, _dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S").encode()
    skills, cmds, agents, mcps = {}, {}, {}, {}
    nfiles, nbytes = 0, 0
    root = os.path.join(cfg, "projects")
    try:
        projects = os.listdir(root)
    except OSError:
        return None
    for proj in projects:
        pdir = os.path.join(root, proj)
        try:
            entries = list(os.scandir(pdir))
        except OSError:
            continue
        for e in entries:
            if not e.name.endswith(".jsonl"):
                continue
            try:
                st = e.stat()
                if st.st_mtime < cutoff:
                    continue
                f = open(e.path, "rb")
            except OSError:
                continue
            nfiles += 1
            nbytes += st.st_size
            with f:
                for line in f:
                    if not (b'"Skill"' in line or b"command-name" in line or b"subagent_type" in line or b"mcp__plugin_" in line):
                        continue
                    ts = RX_TS.search(line)
                    if ts and ts.group(1)[:19] < cutoff_iso:
                        continue
                    for rx, bucket in ((RX_SKILL, skills), (RX_CMD, cmds), (RX_AGENT, agents), (RX_MCP, mcps)):
                        for m in rx.finditer(line):
                            k = m.group(1).decode("utf-8", "replace")
                            bucket[k] = bucket.get(k, 0) + 1
    return {"skills": skills, "commands": cmds, "agents": agents, "mcp": mcps,
            "files": nfiles, "bytes": nbytes} if nfiles else None  # nothing to read: unknown, not "used 0 times"


def all_plugins(cfg):
    """Names of every installed plugin, also the ones that are off: their records must not count for others."""
    try:
        with open(os.path.join(cfg, "plugins", "installed_plugins.json"), encoding="utf-8") as f:
            return {k.split("@")[0] for k in json.load(f).get("plugins", {})}
    except (OSError, ValueError, AttributeError, TypeError):
        return set()


def mcp_owner(tool, plugins):
    """Which plugin a tool belongs to: `tool_box_srv__go` is from `tool_box`, not from `tool` (longest name wins)."""
    return max((p for p in plugins if tool.startswith(p + "_")), key=len, default=None)


def uses_of(item, u, plugins=()):
    n, kind = item["name"], item["kind"]
    if kind == "skill":
        return u["skills"].get(n, 0) + u["commands"].get(n, 0)
    if kind == "command":
        return u["commands"].get(n, 0) + u["skills"].get(n, 0)
    if kind == "agent":
        return u["agents"].get(n, 0)
    if kind == "plugin":
        pre = n + ":"
        total = 0
        for b in ("skills", "commands", "agents"):
            total += sum(v for k, v in u[b].items() if k.startswith(pre))
        total += sum(v for k, v in u["mcp"].items() if mcp_owner(k, set(plugins) | {n}) == n)
        return total
    return 0


# ---------------------------------------------------------------- 3 and 5: files

def big_md_files(folder, threshold):
    out = []
    for dirpath, dirnames, filenames in os.walk(folder):
        dirnames[:] = [d for d in dirnames if not d.startswith(".") and d not in ("node_modules", "__pycache__")]
        for fn in filenames:
            if not fn.endswith(".md") or ".bak" in fn:
                continue
            p = os.path.join(dirpath, fn)
            if os.path.islink(p):
                continue
            t = read(p)
            if t is not None and len(t) > threshold:
                out.append((len(t), p))
    return sorted(out, reverse=True)


def memory_files(cfg):
    """Auto-memory folders. MEMORY.md is what loads at start; the other files are read when needed.
    Several project folders can point to the same memory folder (links); those are counted once."""
    groups = {}
    for mdir in sorted(glob.glob(os.path.join(cfg, "projects", "*", "memory"))):
        real = os.path.realpath(mdir)
        if real in groups:
            groups[real]["shared"] += 1
            continue
        files = sorted(glob.glob(os.path.join(real, "**", "*.md"), recursive=True))
        if not files:
            continue
        total = 0
        index_lines = index_chars = 0
        for p in files:
            t = read(p) or ""
            total += len(t)
            if os.path.basename(p) == "MEMORY.md" and os.path.dirname(p) == real:
                index_lines = t.count("\n") + (1 if t and not t.endswith("\n") else 0)
                index_chars = len(t)
        groups[real] = {"dir": mdir, "files": len(files), "chars": total, "shared": 1,
                        "index_chars": index_chars, "index_lines": index_lines}
    return sorted(groups.values(), key=lambda m: (-m["index_chars"], -m["chars"]))


# ---------------------------------------------------------------- main

def main(argv=None):
    global LANG
    ap = argparse.ArgumentParser(description="Rule checkup (read-only) / 規則健檢（只讀）")
    ap.add_argument("--days", type=int, default=14)
    ap.add_argument("--threshold", type=int, default=8000, help="chars / 字數門檻")
    ap.add_argument("--project", default=os.getcwd())
    ap.add_argument("--memory", action="store_true", help="also check memory files / 一起看記憶檔")
    ap.add_argument("--scan", action="append", default=[], help="extra folder: list .md files over the threshold")
    ap.add_argument("--limit", type=int, default=15, help="max rows per list")
    ap.add_argument("--lang", default="auto", choices=["auto", "en", "zh", "both"])
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args(argv)
    LANG = pick_lang(a.lang)
    cfg = config_dir()
    project = os.path.abspath(os.path.expanduser(a.project))

    report = {"config_dir": cfg, "project": project, "threshold": a.threshold, "days": a.days}

    # 1
    files = []
    all_units = []
    for path, label, on_demand in rule_files(cfg, project):
        text = read(path) or ""
        secs = [{"heading": h, "chars": len(s), "tokens": est_tokens(s)} for h, s in sections(text)]
        files.append({"path": path, "label": label, "on_demand": on_demand, "chars": len(text), "tokens": est_tokens(text),
                      "lines": text.count("\n") + 1 if text else 0, "sections": secs})
        all_units += units(path, text)
    report["rule_files"] = files

    # 2
    exact, near, conflict, totals = find_dupes(all_units, a.limit)
    report["duplicates"] = {
        "exact": [[{"file": u["file"], "line": u["line"], "text": u["text"]} for u in g] for g in exact],
        "similar": [{"ratio": round(r, 2), "a": {"file": x["file"], "line": x["line"], "text": x["text"]},
                     "b": {"file": y["file"], "line": y["line"], "text": y["text"]}} for r, x, y in near],
        "conflict": [{"ratio": round(r, 2), "a": {"file": x["file"], "line": x["line"], "text": x["text"]},
                      "b": {"file": y["file"], "line": y["line"], "text": y["text"]}} for r, x, y in conflict],
        "totals": {"exact": totals[0], "similar": totals[1], "conflict": totals[2]},
    }

    # 3
    over = [{"path": f["path"], "chars": f["chars"]} for f in files if f["chars"] > a.threshold]
    for folder in a.scan:
        for c, p in big_md_files(os.path.abspath(os.path.expanduser(folder)), a.threshold):
            over.append({"path": p, "chars": c})
    report["over_threshold"] = over

    # 4
    inv = inventory(cfg, project)
    usage = count_usage(cfg, a.days)
    plugins = all_plugins(cfg) | {i["name"] for i in inv if i["kind"] == "plugin"}
    for it in inv:
        it["uses"] = uses_of(it, usage, plugins) if usage and it.get("countable", True) else None
    report["usage_scan"] = None if usage is None else {"files": usage["files"], "bytes": usage["bytes"]}
    report["inventory"] = inv

    # 5
    report["memory"] = memory_files(cfg) if a.memory else None

    if a.json:
        json.dump(report, sys.stdout, ensure_ascii=False, indent=1)
        print()
        return 0
    print_report(report, a)
    return 0


def print_report(r, a):
    ch, tk = T("chars"), T("tok")
    print("# " + T("title"))
    print(T("config") + ": " + short(r["config_dir"]))
    print(T("project") + ": " + short(r["project"]))
    print(T("est_note"))
    print()
    print("## " + T("s1"))
    if not r["rule_files"]:
        print("  " + T("none_found"))
    start = [f for f in r["rule_files"] if not f["on_demand"]]
    later = [f for f in r["rule_files"] if f["on_demand"]]
    tc, tt = sum(f["chars"] for f in start), sum(f["tokens"] for f in start)
    for f in r["rule_files"]:
        print(f"  {f['chars']:>7} {ch}  {f['tokens']:>6} {tk}  {short(f['path'])}  [{f['label']}{', ' + T('on_demand') if f['on_demand'] else ''}]")
        for s in f["sections"]:
            print(f"      {s['chars']:>6}  {s['tokens']:>6}  {s['heading']}")
    print(f"  {tc:>7} {ch}  {tt:>6} {tk}  {T('total')}")
    if later:
        print(f"  {sum(f['chars'] for f in later):>7} {ch}  {sum(f['tokens'] for f in later):>6} {tk}  {T('total_on_demand')}")
    print()

    print("## " + T("s2"))
    d = r["duplicates"]
    tot = d["totals"]
    def loc(x):
        return f"{os.path.basename(x['file'])}:{x['line']}"
    def clip(s, n=70):
        return s if len(s) <= n else s[:n - 1] + "…"
    print(f"  {T('dup')}: {tot['exact']}   {T('near')}: {tot['similar']}   {T('conflict')}: {tot['conflict']}")
    if d["exact"]:
        print("  - " + T("dup") + (f" ({T('truncated', n=a.limit)})" if tot["exact"] > a.limit else ""))
        for g in d["exact"]:
            print("    " + ", ".join(loc(x) for x in g) + "  " + clip(g[0]["text"]))
    for key, label in (("similar", "near"), ("conflict", "conflict")):
        if d[key]:
            print("  - " + T(label) + (f" ({T('truncated', n=a.limit)})" if tot[key] > a.limit else ""))
            for x in d[key]:
                print(f"    {x['ratio']:.2f}  {loc(x['a'])}  {clip(x['a']['text'])}")
                print(f"          {loc(x['b'])}  {clip(x['b']['text'])}")
    if not (d["exact"] or d["similar"] or d["conflict"]):
        print("  " + T("nothing"))
    print()

    print("## " + T("s3") + f" ({T('over', t=r['threshold'])})")
    if r["over_threshold"]:
        for x in r["over_threshold"]:
            print(f"  {x['chars']:>7} {ch}  {short(x['path'])}")
    else:
        print("  " + T("nothing"))
    print()

    print("## " + T("s4", d=r["days"]))
    if r["usage_scan"] is None:
        print("  " + T("no_history"))
    else:
        mb = round(r["usage_scan"]["bytes"] / 1048576, 1)
        print("  " + T("scanned", n=r["usage_scan"]["files"], d=r["days"], mb=mb))
        print("  " + T("disabled_note"))
        unused = [i for i in r["inventory"] if i["uses"] == 0]
        used = [i for i in r["inventory"] if i["uses"]]
        print("  - " + T("unused") + f" ({len(unused)})   {T('desc')}")
        for i in sorted(unused, key=lambda i: (i["kind"], -i["desc"])):
            print(f"    {T('kind_' + i['kind']):<8} {i['name']}  ({i['where']})  {i['desc']}")
        if not unused:
            print("    " + T("nothing"))
        unknown = [i for i in r["inventory"] if i["uses"] is None]
        if unknown:
            print("  - " + T("cannot_count") + f" ({len(unknown)})")
            for i in unknown:
                print(f"    {T('kind_' + i['kind']):<8} {i['name']}  ({i['where']})")
        print("  - " + T("used") + f" ({len(used)})")
        for i in sorted(used, key=lambda i: -i["uses"])[: a.limit]:
            print(f"    {i['uses']:>5}  {T('kind_' + i['kind']):<8} {i['name']}")
    print()

    print("## " + T("s5"))
    if r["memory"] is None:
        print("  " + T("mem_off"))
    elif not r["memory"]:
        print("  " + T("none_found"))
    else:
        print("  " + T("mem_cols"))
        for m in r["memory"][: a.limit]:
            flag = []
            if m["index_chars"] > r["threshold"]:
                flag.append("MEMORY.md " + T("over", t=r["threshold"]))
            if m["index_lines"] > 200:
                flag.append(T("mem_200", n=m["index_lines"]))
            shared = f"  (x{m['shared']})" if m["shared"] > 1 else ""
            print(f"  {m['index_chars']:>7} {ch} {m['index_lines']:>4} {T('lines')}   {m['chars']:>7} {ch} {m['files']:>4}   {short(m['dir'])}{shared}" + ("  ! " + "; ".join(flag) if flag else ""))
        if len(r["memory"]) > a.limit:
            print("  " + T("truncated", n=a.limit))


if __name__ == "__main__":
    sys.exit(main())
