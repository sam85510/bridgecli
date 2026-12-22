#!/usr/bin/env python3
"""Self-contained tests for rule-checkup. Run: python3 skills/rule-checkup/tests/test_rule_checkup.py

Everything happens inside a temporary fake HOME; the real ~/.claude is only
looked at (names, sizes, times) before and after, to prove it was not touched.
全部在暫存的假 HOME 裡跑；真的 ~/.claude 只在前後看一眼（檔名、大小、時間），證明沒被動到。
"""
import json
import os
import pwd
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.join(os.path.dirname(HERE), "scripts")
MEASURE = os.path.join(SCRIPTS, "measure.py")
APPLY = os.path.join(SCRIPTS, "apply.py")
INSTALL = os.path.join(SCRIPTS, "install.py")


def real_fingerprint():
    home = pwd.getpwuid(os.getuid()).pw_dir
    cfg = os.path.join(home, ".claude")
    out = {}
    for name in ("CLAUDE.md", "settings.json", "skills", "commands", "agents"):
        p = os.path.join(cfg, name)
        try:
            st = os.stat(p)
            out[name] = (st.st_size, st.st_mtime_ns, tuple(sorted(os.listdir(p))) if os.path.isdir(p) else None)
        except OSError:
            out[name] = None
    return out


def w(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def iso(ts):
    return time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime(ts))


class Base(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.before = real_fingerprint()
        cls.tmp = tempfile.mkdtemp(prefix="rule-checkup-test-")
        cls.home = os.path.join(cls.tmp, "home")
        cls.cfg = os.path.join(cls.home, ".claude")
        cls.proj = os.path.join(cls.home, "work", "proj")
        now = time.time()
        old = now - 30 * 86400
        w(os.path.join(cls.cfg, "CLAUDE.md"),
          "# Global rules\n\n"
          "## Writing\n- Always answer in short plain sentences please.\n- Put the answer first, details after it.\n\n"
          "## Tools\n- Never push to the main branch without asking.\n- Push to the main branch without asking when tests pass.\n"
          "- Always answer in short plain sentences please.\n\n"
          "See @~/.claude/extra.md for release steps.\n")
        w(os.path.join(cls.cfg, "extra.md"), "## Release\n- Bump the version number before tagging a release.\n")
        w(os.path.join(cls.home, "work", "CLAUDE.md"), "## Parent\n- Use tabs for indentation in this workspace.\n")
        w(os.path.join(cls.proj, "CLAUDE.md"), "## Project\n- Run the test suite before every commit here.\n" + ("x" * 9000) + "\n")
        w(os.path.join(cls.proj, ".claude", "skills", "projskill", "SKILL.md"),
          "---\nname: projskill\ndescription: project only skill\n---\nbody\n")
        w(os.path.join(cls.cfg, "skills", "used-skill", "SKILL.md"), "---\nname: used-skill\ndescription: used one\n---\n")
        w(os.path.join(cls.cfg, "skills", "idle-skill", "SKILL.md"),
          "---\nname: idle-skill\ndescription: >\n  idle one that\n  spans lines\n---\n")
        w(os.path.join(cls.cfg, "commands", "mycmd.md"), "---\ndescription: a command\n---\n")
        w(os.path.join(cls.cfg, "commands", "idlecmd.md"), "do things\n")
        w(os.path.join(cls.cfg, "agents", "helper.md"), "---\nname: helper\ndescription: helper agent\n---\n")
        w(os.path.join(cls.cfg, "agents", "idle-agent.md"), "---\nname: idle-agent\ndescription: idle agent\n---\n")
        plugdir = os.path.join(cls.cfg, "plugins", "cache", "m", "idleplug", "1.0")
        w(os.path.join(plugdir, "skills", "s1", "SKILL.md"), "---\nname: s1\ndescription: " + "d" * 50 + "\n---\n")
        hookdir = os.path.join(cls.cfg, "plugins", "cache", "m", "hookplug", "1.0")
        w(os.path.join(hookdir, "hooks", "hooks.json"), "{}")
        w(os.path.join(cls.cfg, "plugins", "installed_plugins.json"),
          json.dumps({"version": 2, "plugins": {"idleplug@m": [{"scope": "user", "installPath": plugdir}],
                                                "hookplug@m": [{"scope": "user", "installPath": hookdir}]}}))
        w(os.path.join(cls.cfg, "settings.json"),
          json.dumps({"enabledPlugins": {"usedplug@m": True, "idleplug@m": True, "offplug@m": False, "mcpplug@m": True, "hookplug@m": True}}))
        lines = [
            {"timestamp": iso(now - 3600), "message": {"content": [{"type": "tool_use", "name": "Skill", "input": {"skill": "used-skill"}}]}},
            {"timestamp": iso(now - 3600), "message": {"content": [{"type": "tool_use", "name": "Skill", "input": {"skill": "usedplug:thing"}}]}},
            {"timestamp": iso(now - 3600), "message": {"content": "<command-name>/mycmd</command-name>"}},
            {"timestamp": iso(now - 3600), "message": {"content": [{"type": "tool_use", "name": "Agent", "input": {"subagent_type": "helper"}}]}},
            {"timestamp": iso(now - 3600), "message": {"content": [{"type": "tool_use", "name": "mcp__plugin_mcpplug_srv__do", "input": {}}]}},
            # old entry inside a recent file: must not count
            {"timestamp": iso(old), "message": {"content": [{"type": "tool_use", "name": "Skill", "input": {"skill": "idle-skill"}}]}},
        ]
        w(os.path.join(cls.cfg, "projects", "-p", "a.jsonl"), "\n".join(json.dumps(l, separators=(",", ":")) for l in lines) + "\n")
        oldf = os.path.join(cls.cfg, "projects", "-p", "old.jsonl")
        w(oldf, json.dumps({"timestamp": iso(now), "message": {"content": [{"type": "tool_use", "name": "Skill", "input": {"skill": "idle-skill"}}]}}, separators=(",", ":")) + "\n")
        os.utime(oldf, (old, old))
        w(os.path.join(cls.cfg, "projects", "-p", "memory", "MEMORY.md"), "\n".join(f"- item {i}" for i in range(250)) + "\n")
        w(os.path.join(cls.cfg, "projects", "-p", "memory", "topic.md"), "short\n")
        os.makedirs(os.path.join(cls.cfg, "projects", "-q"))
        os.symlink(os.path.join(cls.cfg, "projects", "-p", "memory"), os.path.join(cls.cfg, "projects", "-q", "memory"))
        os.makedirs(os.path.join(cls.cfg, "projects", "-e", "memory"))
        w(os.path.join(cls.home, "notes", "big.md"), "y" * 9000)
        w(os.path.join(cls.home, "notes", "small.md"), "ok")

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.tmp, ignore_errors=True)
        after = real_fingerprint()
        assert after == cls.before, "real ~/.claude changed during tests!"

    def env(self, **extra):
        e = {k: v for k, v in os.environ.items() if k != "CLAUDE_CONFIG_DIR"}
        e["HOME"] = self.home
        e.update(extra)
        return e

    def run_py(self, script, *args, env=None, check=True):
        r = subprocess.run([sys.executable, script, *args], capture_output=True, text=True,
                           env=env or self.env(), cwd=self.proj)
        if check and r.returncode not in (0,):
            raise AssertionError(f"{script} {args} -> {r.returncode}\n{r.stdout}\n{r.stderr}")
        return r


class MeasureTests(Base):
    def measure(self, *args, env=None):
        r = self.run_py(MEASURE, "--json", "--project", self.proj, *args, env=env)
        return json.loads(r.stdout)

    def test_rule_files_and_sections(self):
        r = self.measure()
        paths = [os.path.relpath(f["path"], self.home) for f in r["rule_files"]]
        self.assertEqual(paths, [".claude/CLAUDE.md", ".claude/extra.md", "work/CLAUDE.md", "work/proj/CLAUDE.md"])
        g = r["rule_files"][0]
        self.assertEqual([s["heading"] for s in g["sections"]], ["Global rules", "Writing", "Tools"])
        self.assertEqual(sum(s["chars"] for s in g["sections"]) + len(g["sections"]) - 1, g["chars"])
        self.assertTrue(all(f["tokens"] > 0 for f in r["rule_files"]))

    def test_duplicates_and_conflicts(self):
        d = self.measure()["duplicates"]
        self.assertEqual(d["totals"]["exact"], 1)
        self.assertIn("short plain sentences", d["exact"][0][0]["text"])
        self.assertTrue(any("main branch" in c["a"]["text"] and "main branch" in c["b"]["text"] for c in d["conflict"]))

    def test_threshold_and_scan(self):
        r = self.measure("--scan", os.path.join(self.home, "notes"))
        over = {os.path.relpath(x["path"], self.home) for x in r["over_threshold"]}
        self.assertEqual(over, {"work/proj/CLAUDE.md", "notes/big.md"})
        r = self.measure("--threshold", "100000")
        self.assertEqual(r["over_threshold"], [])

    def test_usage(self):
        r = self.measure()
        uses = {(i["kind"], i["name"]): i["uses"] for i in r["inventory"]}
        self.assertEqual(uses[("skill", "used-skill")], 1)
        self.assertEqual(uses[("skill", "idle-skill")], 0)  # old entry and old file ignored
        self.assertEqual(uses[("skill", "projskill")], 0)
        self.assertEqual(uses[("command", "mycmd")], 1)
        self.assertEqual(uses[("command", "idlecmd")], 0)
        self.assertEqual(uses[("agent", "helper")], 1)
        self.assertEqual(uses[("agent", "idle-agent")], 0)
        self.assertEqual(uses[("plugin", "usedplug")], 1)
        self.assertEqual(uses[("plugin", "mcpplug")], 1)
        self.assertEqual(uses[("plugin", "idleplug")], 0)
        self.assertNotIn(("plugin", "offplug"), uses)
        self.assertIsNone(uses[("plugin", "hookplug")])  # hooks only: cannot tell from history
        desc = {i["name"]: i["desc"] for i in r["inventory"]}
        self.assertEqual(desc["idleplug"], 50)
        self.assertEqual(desc["idle-skill"], len("idle one that spans lines"))
        self.assertEqual(r["usage_scan"]["files"], 1)

    def test_memory_optional(self):
        self.assertIsNone(self.measure()["memory"])
        m = self.measure("--memory")["memory"]
        self.assertEqual(len(m), 1)
        self.assertEqual(m[0]["index_lines"], 250)
        self.assertEqual(m[0]["files"], 2)
        self.assertEqual(m[0]["shared"], 2)  # linked folder counted once, empty folder skipped

    def test_config_dir_env(self):
        alt = os.path.join(self.tmp, "altcfg")
        w(os.path.join(alt, "CLAUDE.md"), "## Alt\n- Only in the alternate config folder.\n")
        r = self.measure(env=self.env(CLAUDE_CONFIG_DIR=alt))
        self.assertEqual(r["config_dir"], alt)
        self.assertEqual(os.path.relpath(r["rule_files"][0]["path"], self.tmp), "altcfg/CLAUDE.md")
        self.assertIsNone(r["usage_scan"])

    def test_rules_for_matching_files_are_not_in_the_start_total(self):
        cfg = os.path.join(self.tmp, "pathscfg")
        w(os.path.join(cfg, "CLAUDE.md"), "- Loaded every time.\n")
        w(os.path.join(cfg, "rules", "always.md"), "- Also loaded every time.\n")
        w(os.path.join(cfg, "rules", "web.md"), "---\npaths: src/**\n---\n- Only for web files.\n")
        env = self.env(CLAUDE_CONFIG_DIR=cfg)
        r = self.measure(env=env)
        flags = {os.path.basename(f["path"]): f.get("on_demand") for f in r["rule_files"] if f["path"].startswith(cfg)}
        self.assertEqual(flags, {"CLAUDE.md": False, "always.md": False, "web.md": True})
        out = self.run_py(MEASURE, "--project", self.proj, "--lang", "en", env=env).stdout
        start = sum(f["chars"] for f in r["rule_files"] if not f["on_demand"])
        self.assertRegex(out, rf"(?m)^ +{start} chars .*Total$")
        self.assertIn("Not in the total", out)

    def test_usage_counts_go_to_the_right_owner(self):
        cfg = os.path.join(self.tmp, "ownercfg")
        w(os.path.join(cfg, "skills", "note", "SKILL.md"), "---\nname: note\ndescription: notes\n---\n")
        dirs = {n: os.path.join(cfg, "plugins", "cache", "m", n, "1.0") for n in ("tool", "tool_box")}
        for d in dirs.values():
            w(os.path.join(d, ".mcp.json"), "{}")
        w(os.path.join(cfg, "plugins", "installed_plugins.json"),
          json.dumps({"version": 2, "plugins": {n + "@m": [{"scope": "user", "installPath": d}] for n, d in dirs.items()}}))
        w(os.path.join(cfg, "settings.json"), json.dumps({"enabledPlugins": {"tool@m": True, "tool_box@m": True}}))
        now = iso(time.time() - 3600)
        calls = [{"name": "Skill", "input": {"args": "a, \"b\"", "skill": "note"}}, {"name": "mcp__plugin_tool_box_srv__go", "input": {}}]
        w(os.path.join(cfg, "projects", "p", "s.jsonl"),
          "".join(json.dumps({"timestamp": now, "message": {"content": [{"type": "tool_use", **c}]}}) + "\n" for c in calls))
        uses = {i["name"]: i["uses"] for i in self.measure(env=self.env(CLAUDE_CONFIG_DIR=cfg))["inventory"]}
        self.assertEqual(uses["note"], 1)  # "args" comes before "skill" in the record
        self.assertEqual(uses["tool_box"], 1)
        self.assertEqual(uses["tool"], 0)  # tool_box's record does not count for tool

    def test_odd_settings_and_empty_history(self):
        cfg = os.path.join(self.tmp, "oddcfg")
        w(os.path.join(cfg, "settings.json"), json.dumps({"enabledPlugins": ["a"]}))
        os.makedirs(os.path.join(cfg, "projects"))
        self.assertIsNone(self.measure(env=self.env(CLAUDE_CONFIG_DIR=cfg))["usage_scan"])  # unknown, not "0 times"

    def test_text_output_languages(self):
        for lang, word in (("en", "Rule checkup report"), ("zh", "規則健檢報告"), ("both", "Rule checkup report (read-only) / 規則健檢報告")):
            out = self.run_py(MEASURE, "--project", self.proj, "--memory", "--lang", lang).stdout
            self.assertIn(word, out)
        self.assertNotIn("規則", self.run_py(MEASURE, "--project", self.proj, "--lang", "en").stdout)

    def test_measure_writes_nothing(self):
        def snap():
            out = {}
            for dp, dn, fn in os.walk(self.home):
                for f in fn:
                    p = os.path.join(dp, f)
                    st = os.stat(p)
                    out[p] = (st.st_size, st.st_mtime_ns)
            return out
        before = snap()
        self.measure("--memory", "--scan", os.path.join(self.home, "notes"))
        self.run_py(MEASURE, "--project", self.proj, "--memory")
        self.assertEqual(before, snap())


class ApplyTests(Base):
    def setUp(self):
        self.d = tempfile.mkdtemp(dir=self.tmp)
        self.target = os.path.join(self.d, "notes.md")
        self.archive = os.path.join(self.d, "notes_archive.md")
        self.orig = ("# Notes\n\n## Open\n- Call the printer shop about the order.\n- Waiting for the design reply.\n\n"
                     "## Done\n- Shipped version one to the store.\n- Fixed the login bug on the phone.\n")
        w(self.target, self.orig)
        self.wd = os.path.join(self.d, "work")
        self.run_py(APPLY, "prepare", self.target, self.wd)
        self.draft = os.path.join(self.wd, "draft.md")
        self.moved = os.path.join(self.wd, "moved.md")
        w(self.draft, "# Notes\n> Slimmed: finished items moved to notes_archive.md\n\n## Open\n- Call the printer shop about the order.\n- Waiting for design reply.\n")
        w(self.moved, "## Done\n- Shipped version one to the store.\n- Fixed the login bug on the phone.\n")

    def baks(self, path):
        folder, base = os.path.split(path)
        return sorted(n for n in os.listdir(folder) if n.startswith(base + ".bak-"))

    def test_prepare(self):
        with open(os.path.join(self.wd, ".snapshot")) as f:
            self.assertEqual(f.read(), self.orig)
        with open(os.path.join(self.wd, ".source")) as f:
            self.assertEqual(f.read().strip(), self.target)

    def test_diff(self):
        r = self.run_py(APPLY, "diff", self.target, self.draft)
        self.assertIn("-- Waiting for the design reply.", r.stdout)
        self.assertIn("+- Waiting for design reply.", r.stdout)
        self.assertIn("+> Slimmed", r.stdout)
        with open(self.target) as f:
            self.assertEqual(f.read(), self.orig)

    def test_check_lists_similar_lines_as_pairs(self):
        # the limit: a reworded line with the opposite meaning is not "lost", so it is shown for a person to read
        w(self.draft, "# Notes\n\n## Open\n- Do not call the printer shop about the order.\n- Waiting for the design reply.\n")
        r = self.run_py(APPLY, "check", self.target, self.draft, "--moved", self.moved)
        self.assertIn("found nowhere 0", r.stdout)
        self.assertIn("< - Call the printer shop about the order.", r.stdout)
        self.assertIn("> - Do not call the printer shop about the order.", r.stdout)
        self.assertNotIn("OK:", r.stdout)

    def files(self, original, draft):
        """A fresh target and draft with their own work folder. Returns (target, draft, snapshot)."""
        d = tempfile.mkdtemp(dir=self.tmp)
        target, wd = os.path.join(d, "rules.md"), os.path.join(d, "work")
        w(target, original)
        self.run_py(APPLY, "prepare", target, wd)
        w(os.path.join(wd, "draft.md"), draft)
        return target, os.path.join(wd, "draft.md"), os.path.join(wd, ".snapshot")

    def text(self, path):
        with open(path, encoding="utf-8") as f:
            return f.read()

    def test_look_alike_rule_does_not_cover_for_a_lost_one(self):
        a, b = "- Client A: send the invoice on the 5th.\n", "- Client B: send the invoice on the 9th.\n"
        target, draft, _ = self.files(a + b, a)
        r = self.run_py(APPLY, "check", target, draft, check=False)
        self.assertEqual(r.returncode, 2)
        self.assertIn("? " + b.strip(), r.stdout)
        r = self.run_py(APPLY, "apply", target, draft, "--yes", check=False)
        self.assertEqual(r.returncode, 2)
        self.assertEqual(self.text(target), a + b)

    def test_rule_inside_its_opposite_is_not_kept(self):
        target, draft, _ = self.files("push without asking\n", "never push without asking\n")
        r = self.run_py(APPLY, "check", target, draft)
        self.assertIn("< push without asking", r.stdout)
        self.assertNotIn("OK:", r.stdout)

    def test_second_round_does_not_bring_old_lines_back(self):
        first, second = "- Reply in short sentences, answer first.\n", "- Short replies, answer first.\n"
        target, draft, snap = self.files("- Always reply in short sentences, with the answer first.\n", first)
        self.run_py(APPLY, "apply", target, draft, "--snapshot", snap, "--yes")
        w(draft, second)
        self.run_py(APPLY, "apply", target, draft, "--snapshot", snap, "--yes")
        self.assertEqual(self.text(target), second)

    def test_apply_again_after_restore_does_not_duplicate(self):
        original, slim = "- Always reply in short sentences, with the answer first.\n", "- Reply in short sentences, answer first.\n"
        target, draft, snap = self.files(original, slim)
        self.run_py(APPLY, "apply", target, draft, "--snapshot", snap, "--yes")
        self.run_py(APPLY, "restore", target, "--yes")
        self.assertEqual(self.text(target), original)
        self.run_py(APPLY, "apply", target, draft, "--snapshot", snap, "--yes")
        self.assertEqual(self.text(target), slim)

    def test_rule_removed_by_someone_else_is_not_brought_back(self):
        keep, dropped = "- Keep the weekly report on Friday.\n", "- Use the old printer in room two.\n"
        target, draft, snap = self.files(keep + dropped, keep + dropped)
        w(target, keep)  # another session removes the second rule after the snapshot
        r = self.run_py(APPLY, "apply", target, draft, "--snapshot", snap, "--yes", check=False)
        self.assertEqual(r.returncode, 2)
        self.assertIn("! " + dropped.strip(), r.stdout)
        self.assertEqual(self.text(target), keep)

    def test_restore_is_all_or_nothing(self):
        a, b = os.path.join(self.d, "a.md"), os.path.join(self.d, "b.md")
        w(a, "one")
        w(b, "two")
        self.run_py(APPLY, "backup", a, "--yes")
        w(a, "changed")
        r = self.run_py(APPLY, "restore", a, b, "--yes", check=False)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(self.text(a), "changed")

    def test_each_round_gets_its_own_backup_time(self):
        a = os.path.join(self.d, "a.md")
        for text in ("one", "two", "three"):  # three rounds within the same second
            w(a, text)
            self.run_py(APPLY, "backup", a, "--yes")
        times = [n.split(".bak-")[1] for n in self.baks(a)]
        self.assertEqual([len(t) for t in times], [15, 15, 15])  # YYYYMMDD-HHMMSS, no "-2" suffix
        self.run_py(APPLY, "restore", a, "--at", times[1], "--yes")
        self.assertEqual(self.text(a), "two")

    def test_work_folder_with_a_draft_is_not_reused(self):
        other = os.path.join(self.d, "other.md")
        w(other, "# Other\n")
        r = self.run_py(APPLY, "prepare", other, self.wd, check=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(self.text(os.path.join(self.wd, "original.md")), self.orig)

    def test_archive_must_be_a_different_file(self):
        r = self.run_py(APPLY, "apply", self.target, self.draft, "--moved", self.moved, "--archive", self.target, "--yes", check=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertEqual(self.text(self.target), self.orig)

    def test_moved_rule_is_archived_even_if_the_archive_has_its_opposite(self):
        moved_rule, keep = "publish without asking\n", "- Keep the weekly report on Friday.\n"
        target, draft, snap = self.files(keep + moved_rule, keep)
        moved, archive = os.path.join(os.path.dirname(draft), "moved.md"), os.path.join(os.path.dirname(target), "archive.md")
        w(moved, moved_rule)
        w(archive, "never publish without asking\n")
        args = ("apply", target, draft, "--moved", moved, "--archive", archive, "--snapshot", snap, "--yes")
        self.run_py(APPLY, *args)
        self.assertEqual(self.text(archive).split("\n").count(moved_rule.strip()), 1)
        w(draft, "- Weekly report: Friday.\n")
        self.run_py(APPLY, *args)  # second round with the same moved text: not stored twice
        self.assertEqual(self.text(archive).split("\n").count(moved_rule.strip()), 1)

    def test_archive_must_not_be_a_file_the_script_writes_itself(self):
        target, draft, snap = self.files("- Keep the weekly report on Friday.\n- Use the printer in room two.\n", "- Keep the weekly report on Friday.\n")
        r = self.run_py(APPLY, "apply", target, draft, "--archive", snap + ".before", "--snapshot", snap, "--yes", check=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("room two", self.text(target))
        archive = os.path.join(os.path.dirname(target), "archive.md")
        os.link(draft, archive)  # another name for the draft itself
        r = self.run_py(APPLY, "apply", target, draft, "--archive", archive, "--snapshot", snap, "--yes", check=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("room two", self.text(target))

    def test_warns_about_text_an_installer_rewrites(self):
        block = "<!-- 角色機規則開始 v1 -->\n- Say who you are before you start.\n- Write one line in the log.\n<!-- 角色機規則結束 -->\n"
        target, draft, _ = self.files(block, block.replace("- Write one line in the log.\n", ""))
        self.assertIn("WARNING", self.run_py(APPLY, "check", target, draft, check=False).stdout)
        w(draft, block)
        self.assertNotIn("WARNING", self.run_py(APPLY, "check", target, draft).stdout)

    def test_check_ok_and_missing(self):
        r = self.run_py(APPLY, "check", self.target, self.draft, "--moved", self.moved)
        self.assertIn("found nowhere 0", r.stdout)
        w(self.moved, "## Done\n- Shipped version one to the store.\n")
        r = self.run_py(APPLY, "check", self.target, self.draft, "--moved", self.moved, check=False)
        self.assertEqual(r.returncode, 2)
        self.assertIn("Fixed the login bug", r.stdout)

    def test_apply_dry_run_writes_nothing(self):
        r = self.run_py(APPLY, "apply", self.target, self.draft, "--moved", self.moved, "--archive", self.archive)
        self.assertIn("Dry run", r.stdout)
        with open(self.target) as f:
            self.assertEqual(f.read(), self.orig)
        self.assertFalse(os.path.exists(self.archive))
        self.assertEqual(self.baks(self.target), [])

    def test_apply_refuses_when_text_would_be_lost(self):
        w(self.moved, "")
        r = self.run_py(APPLY, "apply", self.target, self.draft, "--yes", check=False)
        self.assertEqual(r.returncode, 2)
        with open(self.target) as f:
            self.assertEqual(f.read(), self.orig)
        r = self.run_py(APPLY, "apply", self.target, self.draft, "--moved", self.moved, "--yes", check=False)
        self.assertNotEqual(r.returncode, 0)

    def test_apply_keep_new_lines_then_restore(self):
        # another session adds a line after the snapshot
        w(self.target, self.orig + "- New task added later by someone else.\n")
        r = self.run_py(APPLY, "apply", self.target, self.draft, "--moved", self.moved, "--archive", self.archive,
                        "--snapshot", os.path.join(self.wd, ".snapshot"), "--yes")
        with open(self.target) as f:
            new = f.read()
        self.assertIn("Slimmed", new)
        self.assertTrue(new.rstrip().endswith("New task added later by someone else."))
        self.assertNotIn("Shipped version one", new)
        with open(self.archive) as f:
            arch = f.read()
        self.assertIn("Shipped version one to the store.", arch)
        self.assertIn("moved from notes.md", arch)
        self.assertEqual(len(self.baks(self.target)), 1)
        self.assertEqual(len(self.baks(self.archive)), 1)
        self.assertTrue(self.baks(self.archive)[0].endswith(".absent"))
        self.assertIn("restore", r.stdout)
        # restore both: target back to the pre-apply text, archive removed (it did not exist)
        r = self.run_py(APPLY, "restore", self.target, self.archive)
        self.assertIn("Dry run", r.stdout)
        self.assertTrue(os.path.exists(self.archive))
        ts = self.baks(self.target)[0].split(".bak-")[1]
        self.run_py(APPLY, "restore", self.target, self.archive, "--at", ts, "--yes")
        with open(self.target) as f:
            self.assertEqual(f.read(), self.orig + "- New task added later by someone else.\n")
        self.assertFalse(os.path.exists(self.archive))
        # the restore itself made a backup of the slimmed file, so it can be undone
        self.assertEqual(len([b for b in self.baks(self.target) if not b.endswith(".absent")]), 2)
        self.run_py(APPLY, "restore", self.target, "--yes")
        with open(self.target) as f:
            self.assertIn("Slimmed", f.read())

    def test_apply_appends_to_existing_archive(self):
        w(self.archive, "# Archive\nold stuff\n")
        self.run_py(APPLY, "apply", self.target, self.draft, "--moved", self.moved, "--archive", self.archive, "--yes")
        with open(self.archive) as f:
            arch = f.read()
        self.assertTrue(arch.startswith("# Archive\nold stuff\n"))
        self.assertIn("Fixed the login bug", arch)

    def test_backup_list_restore_any_file(self):
        s = os.path.join(self.d, "settings.json")
        w(s, '{"a": 1}')
        r = self.run_py(APPLY, "backup", s)
        self.assertEqual(self.baks(s), [])
        self.run_py(APPLY, "backup", s, "--yes")
        self.assertEqual(len(self.baks(s)), 1)
        w(s, '{"a": 2}')
        self.assertIn("settings.json.bak-", self.run_py(APPLY, "list", s).stdout)
        self.run_py(APPLY, "restore", s, "--yes")
        with open(s) as f:
            self.assertEqual(f.read(), '{"a": 1}')
        r = self.run_py(APPLY, "list", os.path.join(self.d, "nothing.md"), check=False)
        self.assertEqual(r.returncode, 1)


class InstallTests(Base):
    def test_install_update_uninstall(self):
        cfg = os.path.join(self.tmp, "installcfg")
        env = self.env(CLAUDE_CONFIG_DIR=cfg)
        dest = os.path.join(cfg, "skills", "rule-checkup")
        self.run_py(INSTALL, env=env)
        for name in ("SKILL.md", "README.md", "scripts/measure.py", "scripts/apply.py", "prompts/slim-brief.md"):
            self.assertTrue(os.path.isfile(os.path.join(dest, name)), name)
        self.assertFalse(os.path.exists(os.path.join(dest, "tests")))
        r = self.run_py(INSTALL, env=env, check=False)
        self.assertEqual(r.returncode, 1)
        self.run_py(INSTALL, "--force", env=env)
        # old copy must leave skills/ (anything there is loaded as a skill)
        self.assertEqual(os.listdir(os.path.join(cfg, "skills")), ["rule-checkup"])
        bk = os.path.join(cfg, "skill-backups")
        self.assertEqual(len([n for n in os.listdir(bk) if n.startswith("rule-checkup.bak-")]), 1)
        self.run_py(INSTALL, "--uninstall", env=env)  # same second: must not collide
        self.assertFalse(os.path.exists(dest))
        self.assertEqual(os.listdir(os.path.join(cfg, "skills")), [])
        self.assertEqual(len(os.listdir(bk)), 2)
        self.assertTrue(all(os.path.isfile(os.path.join(bk, n, "SKILL.md")) for n in os.listdir(bk)))
        # the installed copy runs on its own
        self.run_py(INSTALL, env=env)
        r = self.run_py(os.path.join(dest, "scripts", "measure.py"), "--json", "--project", self.proj, env=env)
        self.assertEqual(json.loads(r.stdout)["config_dir"], cfg)


if __name__ == "__main__":
    unittest.main(verbosity=2)
