"""Regression checks for the watch engine shipped with Orca."""
import contextlib
import io
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import watch


class WatchRoutingTests(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        home = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        stack.enter_context(patch.multiple(watch, WATCHES=str(home / "watches"), CONFIG=str(home / "config.json"),
                                           LOG=str(home / "sweep.log"), ORCA_PROFILES=str(home / "profiles")))
        self.route = {"agent": "claude", "terminal": "term_original", "worktree": "repo::/test",
                      "provider": {"key": "session_id", "id": "conversation-original"}}
        self.record = {"id": "deadbeef", "status": "open", "what": "a test reply", "session_id": "conversation-original",
                       "cwd": str(home), "orca": self.route, "waiter_pid": 0, "owner_recorded": True}
        watch.save(self.record)

    def command(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            return watch.main(list(args)), out.getvalue()

    def test_ordinary_resume_cannot_reassign(self):
        caller = dict(self.route, provider={"key": "session_id", "id": "conversation-other"})
        with patch.object(watch, "orca_session", return_value=caller):
            self.assertIn("NOT THIS SESSION", self.command("resume", self.record["id"])[1])
        self.assertEqual(watch.load(self.record["id"]), self.record)

    def test_pane_only_cannot_be_adopted_by_a_different_terminal(self):
        route = dict(self.route, provider=None, pane="tab11111-aaaa:leaf1111-bbbb")
        watch.save(dict(self.record, session_id="", orca=route))
        caller = dict(route, terminal="term_other")
        with patch.object(watch, "orca_session", return_value=caller):
            self.assertIn("NOT THIS SESSION", self.command("resume", self.record["id"])[1])

    def test_legacy_overwrite_refuses_to_open_or_close_the_wrong_chat(self):
        wrong = dict(self.route, agent="opencode", terminal="term_other",
                     provider={"key": "session_id", "id": "conversation-other"})
        with patch.object(watch, "_orca") as cli, patch.object(watch, "_orca_rpc") as rpc:
            ok, reason, _ = watch.orca_wake(dict(self.record, orca=wrong), "test pickup")
        self.assertFalse(ok)
        self.assertIn("overwritten", reason)
        cli.assert_not_called()
        rpc.assert_not_called()

    def test_legacy_route_without_original_id_cannot_wake(self):
        record = dict(self.record, session_id="", owner_recorded=False)
        with patch.object(watch, "_orca") as cli, patch.object(watch, "_orca_rpc") as rpc:
            self.assertFalse(watch.orca_wake(record, "test pickup")[0])
        cli.assert_not_called()
        rpc.assert_not_called()

    def test_legacy_move_to_antigravity_preserves_the_destination(self):
        sid = "original-antigravity"
        route = dict(self.route, agent="antigravity", provider={"key": "session_id", "id": sid})
        record = dict(self.record, session_id=sid, owner_recorded=False, orca=route, reassigned_history=[{}])
        self.assertEqual(watch.watch_provider(record), {"key": "conversation_id", "id": sid})

    def test_explicit_id_requires_a_destination_agent(self):
        code, output = self.command("reassign", self.record["id"], "--session-id", "conversation-target")
        self.assertEqual(code, 1)
        self.assertIn("destination agent", output)
        self.assertEqual(watch.load(self.record["id"]), self.record)

    def test_explicit_move_retires_the_old_waiter_and_keeps_the_folder(self):
        watch.save(dict(self.record, waiter_pid=1234, waiter_can_move=True))
        with patch.object(watch, "pid_is_waiter", return_value=True):
            code, _ = self.command("reassign", self.record["id"], "--session-id", "conversation-target",
                                   "--agent", "antigravity")
        self.assertEqual(code, 0)
        moved = watch.load(self.record["id"])
        self.assertEqual(moved["cwd"], self.record["cwd"])
        self.assertEqual(moved["waiter_pid"], 0)
        self.assertNotIn("terminal", moved["orca"])
        self.assertEqual(watch.watch_provider(moved), {"key": "conversation_id", "id": "conversation-target"})

    def test_wake_passes_the_original_conversation_and_workspace_to_orca(self):
        old = {"worktreeId": self.route["worktree"], "agentIdentity": "claude", "writable": False}
        new = {"ok": True, "result": {"terminal": {"handle": "term_reopened", "agentSessionDisposition": "created"}}}
        with patch.object(watch, "_orca_show", return_value=old), patch.object(watch, "_orca_rpc", return_value=new) as rpc, \
                patch.object(watch, "_orca_type", return_value=(True, "")), patch.object(watch, "_orca"):
            self.assertTrue(watch.orca_wake(self.record, "test pickup")[0])
        method, params = rpc.call_args.args
        self.assertEqual(method, "terminal.ensureAgentSession")
        self.assertEqual(params["providerSession"], self.route["provider"])
        self.assertEqual(params["worktree"], "id:" + self.route["worktree"])


if __name__ == "__main__":
    unittest.main()
