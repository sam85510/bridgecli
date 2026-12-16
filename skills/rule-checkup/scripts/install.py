#!/usr/bin/env python3
"""Install the rule-checkup skill into Claude Code / 把規則健檢技能裝進 Claude Code.

  python3 skills/rule-checkup/scripts/install.py            # install / 安裝
  python3 skills/rule-checkup/scripts/install.py --force    # update / 更新
  python3 skills/rule-checkup/scripts/install.py --uninstall  # remove, not deleted / 移除（不刪）

The old copy (on --force or --uninstall) is moved OUT of skills/, to
<config>/skill-backups/rule-checkup.bak-<date-time>, so Claude Code does not load two copies.
舊的那份（--force、--uninstall 時）搬到 skills/ 外面的 <config>/skill-backups/rule-checkup.bak-<日期時間>，
免得 Claude Code 同時載入兩份。

Target / 裝到: $CLAUDE_CONFIG_DIR/skills/rule-checkup (default ~/.claude/skills/rule-checkup).
Use --dest DIR to install somewhere else (for example a project's .claude/skills).
"""
import argparse
import os
import shutil
import sys
import time

SRC = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
COPY = ("SKILL.md", "README.md", "scripts", "prompts")


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dest", help="skills folder (default: <config>/skills)")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--uninstall", action="store_true")
    a = ap.parse_args(argv)
    cfg = os.environ.get("CLAUDE_CONFIG_DIR") or os.path.join(os.path.expanduser("~"), ".claude")
    skills = os.path.abspath(os.path.expanduser(a.dest)) if a.dest else os.path.join(os.path.expanduser(cfg), "skills")
    dest = os.path.join(skills, "rule-checkup")
    ts = time.strftime("%Y%m%d-%H%M%S")
    # keep backups outside the skills folder: anything inside it is loaded as a skill
    backups = os.path.join(os.path.dirname(skills), "skill-backups")

    def move_away():
        os.makedirs(backups, exist_ok=True)
        target = os.path.join(backups, "rule-checkup.bak-" + ts)
        n = 1
        while os.path.exists(target):
            n += 1
            target = os.path.join(backups, f"rule-checkup.bak-{ts}-{n}")
        shutil.move(dest, target)
        return target

    if a.uninstall:
        if not os.path.exists(dest):
            print("Not installed / 沒有裝: " + dest)
            return 1
        print("Removed (kept as) / 已移除（保留在）: " + move_away())
        return 0

    if os.path.realpath(dest) == os.path.realpath(SRC):
        print("Source and target are the same folder / 來源和目的地是同一個資料夾: " + dest)
        return 1
    if os.path.exists(dest):
        if not a.force:
            print("Already installed / 已經裝過: " + dest)
            print("Add --force to update (the old copy is moved to " + backups + ") / 加 --force 更新（舊的搬到 " + backups + "）")
            return 1
        print("Old copy kept as / 舊的留在: " + move_away())
    os.makedirs(dest)
    for name in COPY:
        s = os.path.join(SRC, name)
        if os.path.isdir(s):
            shutil.copytree(s, os.path.join(dest, name), ignore=shutil.ignore_patterns("__pycache__", "*.pyc"))
        elif os.path.isfile(s):
            shutil.copy2(s, os.path.join(dest, name))
    print("Installed / 已安裝: " + dest)
    print("Open a new Claude Code session and type /rule-checkup (or say \"rule checkup\" / 「規則健檢」).")
    print("開一個新的 Claude Code 對話，打 /rule-checkup（或說「規則健檢」）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
