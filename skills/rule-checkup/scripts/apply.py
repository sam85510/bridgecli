#!/usr/bin/env python3
"""rule-checkup / 規則健檢 — back up, swap in a slimmed file safely, and restore.

Your files are not written unless you add --yes; only `prepare` writes, inside its own work folder.
不加 --yes 就只印出會做什麼，不寫你的檔；只有 prepare 會寫，而且只寫它自己的工作資料夾。

Commands / 指令:
  backup  FILE [FILE ...] [--yes]
      Copy each file to FILE.bak-YYYYMMDD-HHMMSS in the same folder.
      每個檔在同一個資料夾備份一份 FILE.bak-年月日-時分秒。
  prepare TARGET WORKDIR
      Copy TARGET to WORKDIR/original.md and WORKDIR/.snapshot (only writes inside WORKDIR).
      Stops if WORKDIR has been used before: use a new folder.
      把要瘦身的檔複製到工作資料夾（只寫工作資料夾）。那個資料夾用過就停，請換一個新的。
  check   TARGET DRAFT [--moved MOVED] [--snapshot SNAP]
      Line-by-line check: lists original lines found in neither DRAFT (same or
      similar) nor MOVED (word for word). Lines that are only SIMILAR to a draft
      line are listed as pairs: read each pair, a similar line may be another rule.
      It catches lost lines, NOT changed meaning (short lines are skipped). Read-only.
      逐行比對：列出瘦身稿和搬走稿都找不到的原文。只是「相似」的行會一對一對列出來，
      每一對都要看過（長得像不代表是同一條規則）。抓得到漏行，抓不到意思被改（很短的行略過）。只讀。
  diff    TARGET DRAFT
      Show a unified diff of TARGET against DRAFT, to read before approving. Read-only.
      顯示原檔和瘦身稿的差異，換上前給人看。只讀。
  apply   TARGET DRAFT [--moved MOVED] [--archive ARCHIVE] [--snapshot SNAP] [--yes]
      Run check; if nothing would be lost, back up TARGET (and ARCHIVE), append
      MOVED (plus any line found nowhere) to ARCHIVE, then write DRAFT to TARGET.
      Lines added to TARGET after the snapshot are kept at the end of the draft.
      先比對；沒漏才備份、把搬走的原文接到封存檔、換上瘦身稿。快照之後別處新加的行會接在最後。
  restore FILE [FILE ...] [--at YYYYMMDD-HHMMSS] [--yes]
      Put back the newest backup (or the one at --at). The current file is
      backed up first, so a restore can be undone too.
      還原成最新（或指定時間）的備份；還原前會先備份現在的檔，所以還原也能再還原。
  list    FILE
      Show the backups of FILE. 列出這個檔的備份。
"""
import argparse
import difflib
import glob
import os
import re
import shutil
import sys
import time

MSG = {
    "dry": ("Dry run: nothing was written. Add --yes to do it.", "試跑：沒有寫任何檔。加 --yes 才會真的做。"),
    "backup": ("backup", "備份"),
    "wrote": ("wrote", "寫入"),
    "removed": ("removed (it did not exist before)", "刪掉（之前本來沒有這個檔）"),
    "would": ("would", "會"),
    "missing_file": ("File not found", "找不到檔案"),
    "summary": ("original {o} chars, draft {d} chars, moved {m} chars, added since snapshot {a} lines, found nowhere {x} lines",
                "原文 {o} 字，瘦身稿 {d} 字，搬走稿 {m} 字，快照後新加 {a} 行，兩邊都找不到 {x} 行"),
    "similar": ("Not found word for word, only a similar line in the draft. Read each pair: is it really the same rule?",
                "找不到一樣的原文，瘦身稿裡只有相似的行。每一對都要看：真的是同一條嗎？"),
    "synced": ("draft and snapshot updated to the new file, so another round can start from here",
               "瘦身稿和快照已更新成換上後的內容，要再改一輪可以直接接著改"),
    "installer_block": ("WARNING: the part between the 角色機規則開始 / 角色機規則結束 markers is rewritten by its installer (role-machine-starter) on every update, so changes there will not last. Leave that part as it is.",
                        "注意：「角色機規則開始」到「角色機規則結束」那段，每次更新角色機都會整段重寫，瘦了也會變回來。那段請維持原樣。"),
    "nowhere": ("Lines found in neither the draft nor the moved text:", "瘦身稿和搬走稿都找不到的原文："),
    "added": ("Lines added to the file after the snapshot (will be kept at the end):", "快照之後新加的行（會接在瘦身稿最後）："),
    "ok": ("OK: every original line is still there word for word (very short lines are not checked).",
           "沒問題：原文每一行都還在（很短的行沒有看）。"),
    "ok_similar": ("No lost line found, but the {n} pairs above are only similar. Check them before swapping in.",
                   "沒找到漏掉的行，但上面 {n} 對只是相似，換上前要一對一對看過。"),
    "need_archive": ("Some text would be lost. Fix the draft, or pass --archive FILE so it is kept there.",
                     "有原文會不見。改好瘦身稿，或加 --archive 檔名 讓它存到封存檔。"),
    "moved_needs_archive": ("--moved needs --archive (where the moved text goes).", "用了 --moved 就要加 --archive（搬走的原文放哪）。"),
    "workdir_used": ("This work folder has been used before. Use a new, empty folder", "這個工作資料夾已經用過，請換一個新的空資料夾"),
    "same_file": ("Two of the files are the same file; one would overwrite the other", "有兩個檔其實是同一個，會互相蓋掉"),
    "gone": ("Removed or changed by someone else since the snapshot, but still in the draft. Take these lines out of the draft, or run prepare again in a new folder:",
             "快照之後，別的對話把這幾行刪掉或改掉了，瘦身稿裡還有。從瘦身稿拿掉，或換一個新資料夾重新 prepare："),
    "restore_none": ("Nothing was restored: every file needs a backup from that time.", "沒有還原任何檔：每個檔都要有那個時間的備份才會動。"),
    "no_backup": ("No backup found", "找不到備份"),
    "restore_hint": ("To undo:", "要還原："),
    "header": ("## {date} moved from {name} / 從 {name} 搬來", "## {date} moved from {name} / 從 {name} 搬來"),
    "nowhere_header": ("(found in neither the draft nor the moved text / 瘦身稿和搬走稿都沒有的原文)",
                       "(found in neither the draft nor the moved text / 瘦身稿和搬走稿都沒有的原文)"),
    "prepared": ("Prepared. Write the slimmed version to {d} and the moved-out text to {m}.",
                 "準備好了。瘦身稿寫到 {d}，搬走的原文寫到 {m}。"),
    "same": ("Draft is identical to the file; nothing to do.", "瘦身稿跟原檔一樣，不用換。"),
}


def pick_lang(arg):
    if arg in ("en", "zh", "both"):
        return arg
    loc = (os.environ.get("LC_ALL") or os.environ.get("LC_MESSAGES") or os.environ.get("LANG") or "").lower()
    return "zh" if loc.startswith("zh") else "en" if loc.startswith("en") else "both"


LANG = "both"


def T(key, **kw):
    en, zh = (s.format(**kw) for s in MSG[key])
    return en if LANG == "en" or en == zh else zh if LANG == "zh" else en + " / " + zh


def read(p):
    with open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def write(p, text):
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)


def stamp():
    return time.strftime("%Y%m%d-%H%M%S")


def backup_path(path, ts):
    p = f"{path}.bak-{ts}"
    n = 1
    while os.path.exists(p) or os.path.exists(p + ".absent"):
        n += 1
        p = f"{path}.bak-{ts}-{n}"
    return p


def fresh_stamp(paths):
    """A time no backup of these files uses yet, so `restore --at` always means one round."""
    while True:
        ts = stamp()
        if not any(os.path.lexists(f"{p}.bak-{ts}{x}") for p in paths for x in ("", ".absent")):
            return ts
        time.sleep(0.2)


def do_backup(path, ts, yes, out):
    """Back up path. If it does not exist, leave an empty .absent marker so restore removes it."""
    bp = backup_path(path, ts)
    if os.path.exists(path):
        out.append(f"  {T('backup') if yes else T('would') + ' ' + T('backup')}: {path} -> {bp}")
        if yes:
            shutil.copy2(path, bp)
    else:
        bp += ".absent"
        out.append(f"  {T('backup') if yes else T('would') + ' ' + T('backup')}: (new file) {bp}")
        if yes:
            write(bp, "")
    return bp


# ---------------------------------------------------------------- compare

def compare(snapshot, current, draft, moved):
    snap_set, draft_set = set(snapshot.split("\n")), {l.strip() for l in draft.split("\n")}
    added = [l for l in current.split("\n") if l.strip() and l not in snap_set and l.strip() not in draft_set]
    # a draft line copied word for word from the original stands for itself only,
    # so it cannot also cover for another rule that looks alike
    originals = {l.strip() for l in snapshot.split("\n")}
    draft_lines = [x.strip() for x in draft.split("\n") if x.strip() and x.strip() not in originals]
    kept = draft_set | {l.strip() for l in moved.split("\n")}  # whole lines: "do X" is not kept by "do not do X"
    missing, similar = [], []
    for l in snapshot.split("\n"):
        s = l.strip()
        if len(s) < 4 or s in kept:
            continue
        best, near = 0.5, None
        for x in draft_lines:
            sm = difflib.SequenceMatcher(None, s[:200], x[:200])
            if sm.quick_ratio() > max(0.6, best) and sm.ratio() > best:
                best, near = sm.ratio(), x
        if near is None:
            missing.append(l)
        else:
            similar.append((s, near))
    return added, missing, similar


BLOCK = re.compile(r"<!-- 角色機規則開始.*?<!-- 角色機規則結束", re.S)


def installer_block_changed(current, draft):
    m = BLOCK.search(current)
    return bool(m) and m.group(0) not in draft


def gone_lines(snapshot, current, draft):
    """Lines someone else removed after the snapshot that the draft would bring back."""
    now, kept = {l.strip() for l in current.split("\n")}, {l.strip() for l in draft.split("\n")}
    return [l for l in snapshot.split("\n") if len(l.strip()) >= 4 and l.strip() not in now and l.strip() in kept]


def file_id(p):
    """Same file, same id: also for links and, on a Mac, for `Notes.md` and `notes.md`."""
    p = os.path.realpath(os.path.expanduser(p))
    try:
        st = os.stat(p)
        return (st.st_dev, st.st_ino)
    except OSError:
        return p


def load_set(a):
    target = os.path.abspath(os.path.expanduser(a.target))
    named = (target, a.draft, a.moved, a.snapshot, a.snapshot and a.snapshot + ".before", getattr(a, "archive", None))
    used = [file_id(p) for p in named if p]
    if len(set(used)) < len(used):
        sys.exit(T("same_file"))
    for p in [target, a.draft] + ([a.moved] if a.moved else []) + ([a.snapshot] if a.snapshot else []):
        if not os.path.isfile(os.path.expanduser(p)):
            sys.exit(T("missing_file") + ": " + p)
    current = read(target)
    snapshot = read(os.path.expanduser(a.snapshot)) if a.snapshot else current
    before = os.path.expanduser(a.snapshot) + ".before" if a.snapshot else ""
    if os.path.isfile(before) and read(before) == current:
        snapshot = current  # the last swap was undone with restore: these lines are the original again, not new ones
    draft = read(os.path.expanduser(a.draft))
    moved = read(os.path.expanduser(a.moved)) if a.moved else ""
    return target, current, snapshot, draft, moved


def report(current, snapshot, draft, moved, added, missing, similar):
    print(T("summary", o=len(snapshot), d=len(draft), m=len(moved), a=len(added), x=len(missing)))
    if added:
        print(T("added"))
        for l in added[:50]:
            print("  + " + l)
    if missing:
        print(T("nowhere"))
        for l in missing:
            print("  ? " + l)
    if similar:
        print(T("similar"))
        for s, x in similar:
            print("  < " + s)
            print("  > " + x)
    gone = gone_lines(snapshot, current, draft)
    if gone:
        print(T("gone"))
        for l in gone:
            print("  ! " + l)
    if installer_block_changed(current, draft):
        print(T("installer_block"))
    return bool(gone)


def cmd_check(a):
    target, current, snapshot, draft, moved = load_set(a)
    added, missing, similar = compare(snapshot, current, draft, moved)
    if report(current, snapshot, draft, moved, added, missing, similar):
        return 2
    print(T("need_archive") if missing else T("ok_similar", n=len(similar)) if similar else T("ok"))
    return 0 if not missing else 2


def cmd_diff(a):
    target = os.path.abspath(os.path.expanduser(a.target))
    for p in (target, a.draft):
        if not os.path.isfile(os.path.expanduser(p)):
            sys.exit(T("missing_file") + ": " + p)
    old, new = read(target).splitlines(True), read(os.path.expanduser(a.draft)).splitlines(True)
    sys.stdout.writelines(difflib.unified_diff(old, new, fromfile=target, tofile=a.draft))
    return 0


def cmd_apply(a):
    if a.moved and not a.archive:
        sys.exit(T("moved_needs_archive"))
    target, current, snapshot, draft, moved = load_set(a)
    added, missing, similar = compare(snapshot, current, draft, moved)
    if report(current, snapshot, draft, moved, added, missing, similar):
        return 2
    if missing and not a.archive:
        print(T("need_archive"))
        return 2
    archived = os.path.abspath(os.path.expanduser(a.archive)) if a.archive else ""
    # already archived in an earlier round? Compare whole lines under this file's own heading:
    # "do X" is not archived just because the archive says "never do X"
    block = T("header", date="", name=os.path.basename(target)).split(" / ")[-1] + "\n\n" + moved.strip() + "\n"
    if moved.strip() and os.path.exists(archived) and block in read(archived) + "\n":
        moved = ""
    new_text = draft
    if added:
        new_text = draft.rstrip("\n") + "\n" + "\n".join(added) + "\n"
    if new_text == current and not (moved or missing):
        print(T("same"))
        return 0
    ts = fresh_stamp([target] + ([archived] if archived else []))
    out = []
    backups = [do_backup(target, ts, a.yes, out)]
    archive_text = None
    if a.archive:
        archive = os.path.abspath(os.path.expanduser(a.archive))
        backups.append(do_backup(archive, ts, a.yes, out))
        block = []
        if moved.strip() or missing:
            block.append(T("header", date=time.strftime("%Y-%m-%d %H:%M"), name=os.path.basename(target)))
        if moved.strip():
            block.append(moved.strip())
        if missing:
            block.append(T("nowhere_header"))
            block.append("\n".join(missing))
        archive_text = "\n\n".join(block)
        out.append(f"  {T('wrote') if a.yes else T('would') + ' ' + T('wrote')}: {archive} (+{len(archive_text)})")
    out.append(f"  {T('wrote') if a.yes else T('would') + ' ' + T('wrote')}: {target} ({len(current)} -> {len(new_text)})")
    if a.yes:
        if archive_text:
            old = read(archive) if os.path.exists(archive) else ""
            write(archive, (old.rstrip("\n") + "\n\n" if old.strip() else "") + archive_text + "\n")
        write(target, new_text)
        if a.snapshot:
            # next round: compare with what is in the file now, or this round's own lines look like someone else's
            write(os.path.expanduser(a.snapshot) + ".before", current)
            write(os.path.expanduser(a.snapshot), new_text)
            write(os.path.expanduser(a.draft), new_text)
            out.append("  " + T("synced"))
    print("\n".join(out))
    files = " ".join(f'"{p}"' for p in [target] + ([os.path.abspath(os.path.expanduser(a.archive))] if a.archive else []))
    if a.yes:
        print(T("restore_hint") + f"\n  python3 \"{os.path.abspath(__file__)}\" restore {files} --at {ts} --yes")
    else:
        print(T("dry"))
    return 0


def backups_of(path):
    pat = re.compile(re.escape(os.path.basename(path)) + r"\.bak-(\d{8}-\d{6}(?:-\d+)?)(\.absent)?$")
    out = []
    folder = os.path.dirname(path) or "."
    for name in os.listdir(folder) if os.path.isdir(folder) else []:
        m = pat.match(name)
        if m:
            out.append((m.group(1), os.path.join(folder, name), bool(m.group(2))))
    def key(x):
        parts = x[0].split("-")
        return (parts[0], parts[1], int(parts[2]) if len(parts) > 2 else 1)
    return sorted(out, key=key)


def cmd_list(a):
    path = os.path.abspath(os.path.expanduser(a.file))
    bs = backups_of(path)
    if not bs:
        print(T("no_backup") + ": " + path)
        return 1
    for ts, p, absent in bs:
        size = "(new file)" if absent else f"{os.path.getsize(p)} B"
        print(f"  {ts}  {size}  {p}")
    return 0


def cmd_restore(a):
    paths = [os.path.abspath(os.path.expanduser(f)) for f in a.files]
    ts_now = fresh_stamp(paths)
    out, plan = [], []
    for path in paths:
        bs = backups_of(path)
        if a.at:
            bs = [b for b in bs if b[0] == a.at or b[0].startswith(a.at + "-")]
        if not bs:
            out.append(f"  {T('no_backup')}: {path}" + (f" @ {a.at}" if a.at else ""))
            continue
        plan.append((path,) + (bs[-1] if not a.at else bs[0]))
    if len(plan) < len(paths):  # all or nothing: half a restore leaves the files out of step
        print("\n".join(out + [T("restore_none")]))
        return 1
    for path, ts, bp, absent in plan:
        do_backup(path, ts_now, a.yes, out)
        if absent:
            out.append(f"  {T('removed') if a.yes else T('would') + ': ' + T('removed')}: {path}")
            if a.yes and os.path.exists(path):
                os.remove(path)
        else:
            out.append(f"  {T('wrote') if a.yes else T('would') + ' ' + T('wrote')}: {bp} -> {path}")
            if a.yes:
                shutil.copy2(bp, path)
    print("\n".join(out))
    if not a.yes:
        print(T("dry"))
    return 0


def cmd_backup(a):
    ts = fresh_stamp([os.path.abspath(os.path.expanduser(f)) for f in a.files])
    out, code = [], 0
    for f in a.files:
        path = os.path.abspath(os.path.expanduser(f))
        if not os.path.exists(path):
            out.append(f"  {T('missing_file')}: {path}")
            code = 1
            continue
        do_backup(path, ts, a.yes, out)
    print("\n".join(out))
    if a.yes:
        files = " ".join(f'"{os.path.abspath(os.path.expanduser(f))}"' for f in a.files)
        print(T("restore_hint") + f"\n  python3 \"{os.path.abspath(__file__)}\" restore {files} --at {ts} --yes")
    else:
        print(T("dry"))
    return code


def cmd_prepare(a):
    target = os.path.abspath(os.path.expanduser(a.target))
    if not os.path.isfile(target):
        sys.exit(T("missing_file") + ": " + target)
    wd = os.path.abspath(os.path.expanduser(a.workdir))
    if any(os.path.exists(os.path.join(wd, f)) for f in ("draft.md", "moved.md", ".snapshot.before")):
        sys.exit(T("workdir_used") + ": " + wd)
    os.makedirs(wd, exist_ok=True)
    shutil.copy2(target, os.path.join(wd, "original.md"))
    shutil.copy2(target, os.path.join(wd, ".snapshot"))
    write(os.path.join(wd, ".source"), target + "\n")
    print(T("prepared", d=os.path.join(wd, "draft.md"), m=os.path.join(wd, "moved.md")))
    return 0


def main(argv=None):
    global LANG
    ap = argparse.ArgumentParser(description="rule-checkup apply / 規則健檢 換上與還原")
    ap.add_argument("--lang", default="auto", choices=["auto", "en", "zh", "both"])
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("backup"); p.add_argument("files", nargs="+"); p.add_argument("--yes", action="store_true")
    p = sub.add_parser("prepare"); p.add_argument("target"); p.add_argument("workdir")
    for name in ("check", "apply"):
        p = sub.add_parser(name)
        p.add_argument("target"); p.add_argument("draft")
        p.add_argument("--moved"); p.add_argument("--snapshot")
        if name == "apply":
            p.add_argument("--archive"); p.add_argument("--yes", action="store_true")
    p = sub.add_parser("diff"); p.add_argument("target"); p.add_argument("draft")
    p = sub.add_parser("restore"); p.add_argument("files", nargs="+"); p.add_argument("--at"); p.add_argument("--yes", action="store_true")
    p = sub.add_parser("list"); p.add_argument("file")
    a = ap.parse_args(argv)
    LANG = pick_lang(a.lang)
    return {"backup": cmd_backup, "prepare": cmd_prepare, "check": cmd_check, "diff": cmd_diff, "apply": cmd_apply,
            "restore": cmd_restore, "list": cmd_list}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
