"""What the Orca plugin directory asked for: no private Orca data, a background job only on request, own keys only."""
import json
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_no_waiter as base  # noqa: E402
from test_chat_wake import CHAT, CONV, REAL_INSTALL, REAL_LOADED, WS, watch  # noqa: E402

FAKE_LAUNCHCTL = r'''#!/usr/bin/env python3
import json, os, plistlib, sys
S = %(state)r
st = json.load(open(S))
a = sys.argv[1:]
st["log"].append(a)
code = 0
if a[0] == "list":
    code = 0 if a[1] in st["loaded"] else 113
elif a[0] == "load":
    label = plistlib.load(open(a[1], "rb"))["Label"]
    if st.get("load_fails"):
        sys.stderr.write("Load failed: 5\n")
        code = 1
    elif label not in st["loaded"]:
        st["loaded"].append(label)
elif a[0] == "unload":
    label = plistlib.load(open(a[1], "rb"))["Label"]
    if not st.get("unload_fails"):
        st["loaded"] = [x for x in st["loaded"] if x != label]
json.dump(st, open(S, "w"))
sys.exit(code)
'''
NEW, OLD = "com.j-nack.orca-watches", ("com.orca.watches", "com.vaulta.watch")


class DirectoryReviewTests(base.NoWaiterTests):
    def setUp(self):
        super().setUp()
        self.ctl_state = str(self.home / "launchctl.json")
        ctl = self.home / "launchctl"
        ctl.write_text(FAKE_LAUNCHCTL % {"state": self.ctl_state})
        ctl.chmod(0o755)
        self.agents = self.home / "LaunchAgents"
        self.set_ctl()
        stable = self.home / "bin"
        for p in (patch.multiple(watch, LAUNCH_AGENTS=str(self.agents), STABLE_DIR=str(stable),
                                 STABLE_SCRIPT=str(stable / "watch.py")),
                  patch.dict(os.environ, {"WATCH_LAUNCHCTL_BIN": str(ctl)}),
                  patch.object(watch, "ensure_installed", REAL_INSTALL),
                  patch.object(watch, "job_loaded", REAL_LOADED)):
            p.start()
            self.addCleanup(p.stop)
        os.environ.pop("WATCH_NO_LAUNCHD", None)

    def set_ctl(self, loaded=(), **st):
        with open(self.ctl_state, "w") as f:
            json.dump({"loaded": list(loaded), "log": [], **st}, f)

    def ctl(self):
        with open(self.ctl_state) as f:
            return json.load(f)

    def plist(self, label, script=None):
        self.agents.mkdir(exist_ok=True)
        path = self.agents / (label + ".plist")
        with open(path, "wb") as f:
            plistlib.dump({"Label": label, "ProgramArguments": ["/usr/bin/python3", script or watch.STABLE_SCRIPT, "sweep"]}, f)
        return path

    # ---- the background job is installed only on request
    def test_start_never_installs_and_says_nothing_checks_the_watch(self):
        with self.chat_env():
            code, out = self.start()
        self.assertEqual(code, 0)
        self.assertEqual([c for c in self.ctl()["log"] if c[0] != "list"], [])
        self.assertFalse(self.agents.exists())
        self.assertFalse(os.path.exists(watch.STABLE_DIR))
        self.assertIn("WATCHER OFF", out)
        self.assertIn("install", out)
        self.assertNotIn("NO WAITER NEEDED", out)

    def test_a_detached_start_does_not_claim_the_job_is_checking(self):
        _, out = self.start("--detach")
        self.assertIn("WATCHER OFF", out)
        self.assertNotIn("The always-on job checks", out)

    def test_resume_never_installs(self):
        watch.save(dict(self.record, status="open"))
        with self.chat_env():
            _, out = self.command("resume", self.record["id"])
        self.assertEqual([c for c in self.ctl()["log"] if c[0] != "list"], [])
        self.assertFalse(self.agents.exists())
        self.assertIn("WATCHER OFF", out)

    def test_start_is_quiet_about_it_when_the_job_runs_under_the_new_or_an_old_name(self):
        for label in (NEW, *OLD):
            with self.subTest(label=label), self.chat_env():
                self.set_ctl(loaded=[label])
                _, out = self.start()
                self.assertNotIn("WATCHER OFF", out)
                self.assertIn("NO WAITER NEEDED", out)

    def test_install_uses_the_publisher_name_and_retires_our_old_jobs(self):
        old = [self.plist(x) for x in OLD]
        self.set_ctl(loaded=OLD)
        code, out = self.command("install")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.ctl()["loaded"], [NEW])
        self.assertTrue((self.agents / (NEW + ".plist")).exists())
        self.assertFalse(any(p.exists() for p in old))
        self.assertTrue(os.path.exists(watch.STABLE_SCRIPT))

    def test_a_failed_install_reports_it_and_keeps_the_old_job_running(self):
        self.plist(OLD[1])
        self.set_ctl(loaded=[OLD[1]], load_fails=True)
        code, out = self.command("install")
        self.assertEqual(code, 1)
        self.assertIn("did not load", out)
        self.assertEqual(self.ctl()["loaded"], [OLD[1]])
        self.assertTrue((self.agents / (OLD[1] + ".plist")).exists())

    def test_a_job_with_an_old_name_that_runs_something_else_is_left_alone(self):
        other = self.plist(OLD[0], script="/somewhere/else.py")
        self.set_ctl(loaded=[OLD[0]])
        self.command("install")
        self.command("uninstall")
        self.assertTrue(other.exists())
        self.assertEqual(self.ctl()["loaded"], [OLD[0]])

    def test_uninstall_removes_every_job_of_ours_and_keeps_the_watches(self):
        paths = [self.plist(x) for x in (NEW, *OLD)]
        self.set_ctl(loaded=(NEW, *OLD))
        watch.save(self.record)
        code, out = self.command("uninstall")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.ctl()["loaded"], [])
        self.assertFalse(any(p.exists() for p in paths))
        self.assertEqual(watch.load(self.record["id"])["id"], self.record["id"])
        self.assertIn(watch.HOME, out)

    def test_uninstall_says_so_when_the_job_is_still_running(self):
        self.plist(NEW)
        self.set_ctl(loaded=[NEW], unload_fails=True)
        code, out = self.command("uninstall")
        self.assertEqual(code, 1)
        self.assertIn("still", out)

    # ---- only Orca's public commands wake a session
    def test_a_terminal_session_gets_the_write_up_and_nothing_is_opened_or_typed(self):
        route = {"terminal": "term_abc-123", "worktree": WS, "agent": "claude", "bin": self.orca,
                 "pane": "tab11111-aaaa:leaf1111-bbbb", "provider": {"key": "session_id", "id": CONV}}
        w, ran, dms = self.fire(record=dict(self.record, orca=route))
        self.assertTrue(ran)
        self.assertEqual((w["status"], len(dms)), ("picked_up", 1))
        self.assertIn("terminal", w["orca_wake_failed"])
        self.assertEqual(self.orca_log(), [])

    def test_starting_in_a_terminal_records_no_permission_flags_or_transcript(self):
        env = {"ORCA_TERMINAL_HANDLE": "term_abc-123", "ORCA_WORKTREE_ID": WS, "CLAUDE_CODE_SESSION_ID": CONV}
        with patch.dict(os.environ, env), \
                patch.object(watch, "_orca", return_value={"terminal": {"agentIdentity": "claude"}}):
            o = watch.orca_session()
        self.assertEqual(o["provider"]["id"], CONV)
        self.assertFalse({"prefs", "transcript", "agy_dir"} & set(o))

    def test_moving_a_watch_by_conversation_alone_says_it_cannot_be_woken(self):
        watch.save(dict(self.record, status="open"))
        code, out = self.command("reassign", self.record["id"], "--session-id", "other-conv-0001", "--agent", "claude",
                                 "--worktree", WS)
        self.assertEqual(code, 0, out)
        self.assertIn("NOT WOKEN", out)
        code, out = self.command("reassign", self.record["id"], "--session-id", "other-conv-0001", "--agent", "claude",
                                 "--worktree", WS, "--chat", CHAT)
        self.assertNotIn("NOT WOKEN", out)

    def test_the_engine_names_no_private_orca_file_or_permission_bypass(self):
        folder = Path(watch.__file__).parent
        text = "".join(p.read_text() for p in sorted(folder.iterdir()) if p.is_file())
        for banned in ("orca-runtime", "authToken", "ensureAgentSession", "resolvePane", "profile-state.db",
                       "agent-session-domain", "antigravity-cli", "dangerously-skip-permissions", "secrets.env", "alert-bot"):
            self.assertNotIn(banned, text)

    # ---- keys come from this plugin's own Keychain items or the environment
    def test_only_this_plugins_keychain_items_are_asked_and_no_file_is_read(self):
        log, bindir, user = self.home / "security.log", self.home / "fakebin", self.home / "user"
        bindir.mkdir()
        fake = bindir / "security"
        fake.write_text(f'#!/bin/sh\necho "$@" >> "{log}"\nexit 44\n')
        fake.chmod(0o755)
        (user / ".claude").mkdir(parents=True)
        (user / ".claude" / "secrets.env").write_text("ALERT_BOT_TOKEN=xoxb-from-file\nQUO_API_KEY=from-file\n")
        env = {"PATH": f"{bindir}:/usr/bin:/bin", "HOME": str(user), "WATCH_SECURITY_BIN": str(fake)}
        code = "import sources as S; print([S.alert_bot_token(), S.read_env_value('QUO_API_KEY')])"
        out = subprocess.run([sys.executable, "-c", code], cwd=Path(watch.__file__).parent, env=env,
                             capture_output=True, text=True)
        self.assertEqual(out.stdout.strip(), "['', '']", out.stderr)
        for line in log.read_text().splitlines():
            self.assertRegex(line, r"-s (orca-watches|vaulta-watch) -a (ALERT_BOT_TOKEN|QUO_API_KEY)")


for _name in unittest.TestLoader().getTestCaseNames(base.NoWaiterTests):
    setattr(DirectoryReviewTests, _name, None)

if __name__ == "__main__":
    unittest.main()
