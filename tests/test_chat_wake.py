"""Waking a watch's Orca chat (the chat pane, no terminal) with a fake orca CLI; nothing real is touched."""
import contextlib
import io
import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

_HOME = tempfile.mkdtemp(prefix="watch-test-home-")
os.environ.setdefault("WATCH_HOME", _HOME)        # never the real watch folder, even on first import
os.environ["WATCH_NO_LAUNCHD"] = "1"
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import watch  # noqa: E402

CHAT = "chat0001-aaaa-bbbb"
CONV = "chatconv-0001-cccc"
WS = "repo::/x/chatws"
IDLE = [{"orcaSessionId": CHAT, "kind": "chat", "agent": "claude", "state": "done", "worktreeId": WS}]

FAKE_ORCA = r'''#!/usr/bin/env python3
import json, sys
S = %(state)r
st = json.load(open(S))
a = [x for x in sys.argv[1:] if x != "--json"]
st.setdefault("log", []).append(a)
json.dump(st, open(S, "w"))
def out(result, error=None):
    print(json.dumps({"ok": error is None, "result": result, **({"error": error} if error else {})}))
    sys.exit(0)
up = st.get("orca_up", True)
if a[:1] == ["status"]:
    out({"app": {"running": up}, "runtime": {"reachable": up, "state": "ready" if up else "stopped"}}) if not st.get("status_error") or up else out(None, {"code": "runtime_unavailable"})
if a[:1] == ["open"]:
    if st.get("open_starts_orca"):
        st["orca_up"] = True
        json.dump(st, open(S, "w"))
    out({"opened": True})
if not up:
    out(None, {"code": "runtime_unavailable"})
if a[:2] == ["agent", "show"]:
    out(None, {"code": "agent_unknown"}) if st.get("chat_gone") else out({"places": st.get("places", [])})
if a[:2] == ["agent", "send"]:
    r = st.get("chat_send", {"status": "accepted", "receipt": {"requestId": "req-0001-abcd"}})
    out(None, r["error"]) if "error" in r else out(r)
if a[:2] == ["agent", "wait"]:
    out(st.get("chat_wait", {"status": "done", "outcome": "success"}))
out(None, {"code": "unexpected"})
'''


class ChatWakeTests(unittest.TestCase):
    def setUp(self):
        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        home = Path(stack.enter_context(tempfile.TemporaryDirectory()))
        self.home = home
        self.state = str(home / "orca-state.json")
        bindir = home / "orca-bin"
        bindir.mkdir()
        self.orca = str(bindir / "orca")
        with open(self.orca, "w") as f:
            f.write(FAKE_ORCA % {"state": self.state})
        os.chmod(self.orca, 0o755)
        self.bindir = str(bindir)
        self.set_orca(places=IDLE)
        stack.enter_context(patch.multiple(
            watch, HOME=str(home), WATCHES=str(home / "watches"), CARDS=str(home / "cards"),
            PICKUPS=str(home / "pickups"), CONFIG=str(home / "config.json"), LOG=str(home / "sweep.log"),
            ORCA_PROFILES=str(home / "profiles"), ORCA_RUNTIME=str(home / "no-runtime.json"),
            ORCA_AGENT_DB=str(home / "agent-session-domain.db"), ORCA_BIN=self.orca))
        stack.enter_context(patch.object(watch, "ensure_installed", lambda quiet=False: None))
        stack.enter_context(patch.object(watch, "_pause", lambda s: None))
        self.rpc = stack.enter_context(patch.object(watch, "_orca_rpc", return_value=None))
        stack.enter_context(patch.object(watch, "_agent_argv", lambda names: []))
        # The test may itself run inside an Orca session: none of the caller's Orca or agent ids leak in.
        stack.enter_context(patch.dict(os.environ, {"CLAUDE_CONFIG_DIR": str(home / "claude-config")}))
        for k in ("ORCA_STRUCTURED_SESSION", "ORCA_AGENT_SESSION_ID", "ORCA_TERMINAL_HANDLE", "ORCA_WORKTREE_ID",
                  "ORCA_PANE_KEY", "ORCA_CLI_BIN_DIR", *(var for var, _k in watch.ORCA_PROVIDER_ENV.values())):
            os.environ.pop(k, None)
        self.route = {"chat": CHAT, "bin": self.orca, "agent": "claude", "worktree": WS,
                      "provider": {"key": "session_id", "id": CONV}}
        self.record = {"id": "c0ffee01", "status": "picking_up", "what": "a test reply", "session_id": CONV,
                       "cwd": str(home), "orca": self.route, "waiter_pid": 0, "owner_recorded": True,
                       "pickup": "claude", "created": time.time(), "expires": time.time() + 86400,
                       "pending": {"changes": ["a reply arrived"], "at": time.time()}}

    # ---- helpers
    def set_orca(self, **st):
        with open(self.state, "w") as f:
            json.dump(st, f)

    def orca_log(self):
        with open(self.state) as f:
            return json.load(f).get("log", [])

    def sends(self):
        return [c for c in self.orca_log() if c[:2] == ["agent", "send"]]

    def chat_env(self, chat=CHAT, conv=CONV):
        return patch.dict(os.environ, {"ORCA_STRUCTURED_SESSION": "1", "ORCA_AGENT_SESSION_ID": chat,
                                       "ORCA_CLI_BIN_DIR": self.bindir, "ORCA_TERMINAL_HANDLE": "structworker_0000",
                                       "CLAUDE_CODE_SESSION_ID": conv})

    def chat_db(self, records):
        db = watch.ORCA_AGENT_DB
        if os.path.exists(db):
            os.remove(db)
        with contextlib.closing(sqlite3.connect(db)) as c:
            c.execute("create table agent_session_records (session_id text, record_json text)")
            for chat, conv, ws in records:
                c.execute("insert into agent_session_records values (?, ?)", (chat, json.dumps({
                    "sessionId": chat, "provider": "claude", "location": {"workspaceId": ws},
                    "providerHandleChain": [{"handle": {"provider": "claude", "sessionId": "older-conv-0000"}},
                                            {"handle": {"provider": "claude", "sessionId": conv}}]})))
            c.commit()

    def command(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            return watch.main(list(args)), out.getvalue()

    def fire(self, record=None, **orca_state):
        """Run the pickup for a fired watch; returns (record after, whether the read-only run ran, DMs)."""
        self.set_orca(**({"places": IDLE} | orca_state))
        watch.save(dict(record or self.record))
        ran, dms = [], []
        runner = lambda w: (ran.append(1), (True, "A write-up"))[1]  # noqa: E731
        dm = lambda text, channel=None: (dms.append(text), {"ts": "1"})[1]  # noqa: E731
        with contextlib.redirect_stdout(io.StringIO()):
            watch.cmd_pickup(type("A", (), {"id": self.record["id"]})(), dm=dm, runner=runner)
        return watch.load(self.record["id"]), bool(ran), dms

    # ---- detection
    def test_chat_session_is_recorded_without_a_terminal(self):
        with self.chat_env():
            o = watch.orca_session()
        self.assertEqual(o.get("chat"), CHAT)
        self.assertEqual(o.get("agent"), "claude")
        self.assertEqual(o.get("worktree"), WS)
        self.assertEqual(o.get("provider"), {"key": "session_id", "id": CONV})
        self.assertNotIn("terminal", o)

    def test_terminal_session_is_unchanged_outside_a_chat(self):
        env = {"ORCA_TERMINAL_HANDLE": "term_abc-123", "ORCA_WORKTREE_ID": WS, "ORCA_CLI_BIN_DIR": self.bindir}
        with patch.dict(os.environ, env):
            o = watch.orca_session()
        self.assertEqual(o.get("terminal"), "term_abc-123")
        self.assertNotIn("chat", o)

    # ---- the wake
    def test_idle_chat_gets_the_fixed_line_and_no_terminal_is_touched(self):
        w, ran, dms = self.fire()
        s = self.sends()
        self.assertTrue(w.get("woke_orca"))
        self.assertFalse(ran)
        self.assertEqual(w["status"], "picked_up")
        self.assertEqual(len(s), 1)
        self.assertEqual(s[0][2], "orca_session_id:" + CHAT)
        self.assertEqual(s[0][s[0].index("--text") + 1],
                         watch._wake_text(self.record, w["pickup_file"]))
        self.assertTrue(s[0][s[0].index("--text") + 1].startswith(
            watch.ORCA_WAKE_TEXT.format(id=self.record["id"], pickup=w["pickup_file"])))
        self.assertNotIn("a reply arrived", json.dumps(self.orca_log()))     # never the changed data
        self.assertFalse(any(c[0] == "terminal" for c in self.orca_log()))
        self.rpc.assert_not_called()
        self.assertTrue(any(c[:2] == ["agent", "wait"] and c[2] == "req-0001-abcd" for c in self.orca_log()))
        self.assertEqual(w["orca"].get("chat"), CHAT)
        self.assertNotIn("terminal", w["orca"])
        self.assertEqual(dms, [])                          # the woken chat reports back; no notice yet
        self.assertIn("a reply arrived", w["await_report"]["happened"])

    def test_a_chat_that_cannot_take_it_falls_back_to_the_write_up(self):
        cases = [
            ({"places": []}, "closed"),
            ({"chat_gone": True}, "no longer knows"),
            ({"places": [dict(IDLE[0], agent="codex")]}, "different agent"),
            ({"chat_send": {"error": {"code": "agent_send_refused"}}}, "agent_send_refused"),
            ({"chat_wait": {"status": "refused"}}, "refused"),
        ]
        for state, why in cases:
            with self.subTest(why=why, state=state):
                w, ran, _ = self.fire(**state)
                self.assertTrue(ran)
                self.assertFalse(w.get("woke_orca"))
                self.assertIn(why, w.get("orca_wake_failed", ""))
                self.assertEqual(w["status"], "picked_up")       # by the read-only run, not lost
                self.assertTrue(w.get("pickup_file"))

    def test_a_turn_still_running_after_the_short_wait_counts_as_woken(self):
        w, ran, _ = self.fire(chat_wait={"status": "timed_out"})
        self.assertTrue(w.get("woke_orca"))
        self.assertFalse(ran)

    def test_orca_wake_false_turns_the_chat_wake_off(self):
        watch.save_config({"orca_wake": False})
        w, ran, _ = self.fire()
        self.assertTrue(ran)
        self.assertEqual(self.orca_log(), [])

    def test_a_cleared_chat_is_not_sent_to(self):
        self.chat_db([(CHAT, "cleared-conv-9999", WS)])
        w, ran, _ = self.fire()
        self.assertTrue(ran)
        self.assertEqual(self.sends(), [])
        self.assertIn("different conversation", w.get("orca_wake_failed", ""))
        self.chat_db([(CHAT, CONV, WS)])
        w, ran, _ = self.fire()
        self.assertTrue(w.get("woke_orca"))
        self.assertEqual(len(self.sends()), 1)

    def test_a_due_follow_up_is_sent_to_the_chat_and_the_watch_stays_open(self):
        rec = dict(self.record, status="open", nudge_pending={"k": 1, "started": time.time()}, nudge_days=[1])
        rec.pop("pending")
        w, _, _ = self.fire(record=rec)
        s = self.sends()
        self.assertTrue(s)
        self.assertIn("follow-up", s[0][s[0].index("--text") + 1])
        self.assertEqual(w["status"], "open")
        self.assertTrue(w["nudge_note"].get("session_told"))
        self.assertEqual(w["orca"].get("chat"), CHAT)

    # ---- never raises, whatever the route looks like
    def test_no_route_shape_can_raise_or_lose_the_pickup(self):
        shapes = [
            {"chat": CHAT},                                         # chat with nothing else, Orca not answering
            {"chat": "bad id!", "agent": "claude"},                  # malformed chat id
            {"agent": "claude", "worktree": WS, "assigned": True,   # terminal route without a terminal
             "provider": {"key": "session_id", "id": CONV}},
            {"pane": "tab11111-aaaa:leaf1111-bbbb", "agent": "claude", "worktree": WS},
            {"terminal": "term_abc-123"},                           # terminal with nothing else
            {"agent": "claude", "provider": "not a dict"},
            ["not", "a", "dict"],
            "a string",
        ]
        for route in shapes:
            with self.subTest(route=route):
                self.set_orca(chat_gone=True)
                with patch.object(watch, "_orca_rpc", return_value={"ok": False}):
                    ok, why, new = watch.orca_wake(dict(self.record, orca=route), "pickup.md")
                self.assertFalse(ok)
                self.assertTrue(why)
                self.assertEqual(new, "")
                w, ran, _ = self.fire(record=dict(self.record, orca=route), chat_gone=True)
                self.assertTrue(ran, w)
                self.assertTrue(w.get("pickup_file"))

    def test_an_unexpected_error_inside_the_wake_falls_back(self):
        with patch.object(watch, "orca_chat_wake", side_effect=KeyError("terminal")):
            w, ran, _ = self.fire()
        self.assertTrue(ran)
        self.assertIn("KeyError", w.get("orca_wake_failed", ""))
        self.assertEqual(w["status"], "picked_up")
        self.assertTrue(w.get("pickup_file"))

    # ---- ownership and moves
    def test_another_chat_cannot_take_a_chats_watch_by_resuming_it(self):
        watch.save(dict(self.record, status="open"))
        self.set_orca(places=[dict(IDLE[0], orcaSessionId="chat0002-dddd-eeee")])
        with self.chat_env(chat="chat0002-dddd-eeee", conv="otherconv-0002-ffff"):
            _, out = self.command("resume", self.record["id"])
        self.assertIn("NOT THIS SESSION", out)
        self.assertEqual(watch.load(self.record["id"])["orca"]["chat"], CHAT)

    def test_an_older_chat_watch_gains_its_chat_route_on_resume(self):
        watch.save(dict(self.record, status="open", orca=None))
        with self.chat_env(), patch.object(watch, "wait", return_value=0):
            _, out = self.command("resume", self.record["id"])
        m = watch.load(self.record["id"])
        self.assertIn("RESUMED", out)
        self.assertEqual((m.get("orca") or {}).get("chat"), CHAT)
        self.assertEqual(m["orca"].get("provider"), {"key": "session_id", "id": CONV})

    def term_watch(self):
        watch.save(dict(self.record, status="open", session_id="term-conv-0001",
                        orca={"terminal": "term_abc-123", "worktree": "repo::/x/ws", "agent": "claude",
                              "bin": self.orca, "provider": {"key": "session_id", "id": "term-conv-0001"}}))

    def test_reassign_by_conversation_id_finds_the_chat(self):
        self.term_watch()
        self.chat_db([(CHAT, CONV, WS)])
        code, out = self.command("reassign", self.record["id"], "--session-id", CONV, "--agent", "claude")
        m = watch.load(self.record["id"])
        self.assertEqual(code, 0, out)
        self.assertEqual(m["orca"].get("chat"), CHAT)
        self.assertEqual(m["orca"].get("worktree"), WS)
        self.assertNotIn("terminal", m["orca"])
        self.assertEqual(m["orca"]["provider"], {"key": "session_id", "id": CONV})
        w, ran, _ = self.fire(record=dict(m, status="picking_up", pending=self.record["pending"]))
        self.assertTrue(w.get("woke_orca"))
        self.assertTrue(self.sends())
        self.rpc.assert_not_called()

    def test_reassign_as_the_panel_calls_it_keeps_the_panels_workspace(self):
        self.term_watch()
        self.chat_db([(CHAT, CONV, WS)])
        code, out = self.command("reassign", self.record["id"], "--cwd", str(self.home), "--worktree", "ws-from-panel",
                                 "--terminal", "", "--agent", "claude", "--session-id", CONV)
        m = watch.load(self.record["id"])
        self.assertEqual(code, 0, out)
        self.assertEqual(m["orca"].get("chat"), CHAT)
        self.assertEqual(m["orca"].get("worktree"), "ws-from-panel")

    def test_reassign_chat_flag(self):
        self.term_watch()
        code, out = self.command("reassign", self.record["id"], "--session-id", CONV, "--agent", "claude",
                                 "--worktree", WS, "--chat", "orca_session_id:" + CHAT)
        m = watch.load(self.record["id"])
        self.assertEqual(code, 0, out)
        self.assertEqual(m["orca"].get("chat"), CHAT)
        self.assertNotIn("terminal", m["orca"])
        code, out = self.command("reassign", self.record["id"], "--session-id", CONV, "--agent", "claude",
                                 "--chat", CHAT, "--terminal", "term_abc-123")
        self.assertEqual(code, 1)
        self.assertIn("not both", out)
        code, out = self.command("reassign", self.record["id"], "--session-id", CONV, "--agent", "claude",
                                 "--chat", "bad id!")
        self.assertEqual(code, 1)
        self.assertIn("Invalid destination chat", out)

    def test_reassign_from_inside_the_chat_needs_no_flags(self):
        self.term_watch()
        with self.chat_env():
            code, out = self.command("reassign", self.record["id"])
        m = watch.load(self.record["id"])
        self.assertEqual(code, 0, out)
        self.assertEqual(m["orca"].get("chat"), CHAT)
        self.assertEqual(m["session_id"], CONV)
        self.assertNotIn("terminal", m["orca"])


if __name__ == "__main__":
    unittest.main()
