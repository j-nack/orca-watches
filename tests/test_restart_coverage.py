"""A Mac restart: the sweep's gap note, and a chat wake that waits for Orca to come back. Fake orca, temp WATCH_HOME."""
import contextlib
import io
import json
import os
import time
import unittest
from unittest.mock import patch

import test_chat_wake as base          # same fake orca CLI and record shapes
from test_chat_wake import CHAT, CONV, WS, IDLE, watch


class RestartTests(base.ChatWakeTests):
    def setUp(self):
        super().setUp()
        self.boot = patch.object(watch, "boot_time", return_value=None)
        self.boot.start()
        self.addCleanup(self.boot.stop)
        self.t0 = time.time()

    # ---- the "Mac was down" note
    def sweep(self, at, dm=None, **orca_state):
        self.set_orca(**({"places": IDLE} | orca_state))
        dms = [] if dm is None else dm
        launched = []
        with patch.object(watch, "now", return_value=at), contextlib.redirect_stdout(io.StringIO()):
            watch.cmd_sweep(type("A", (), {})(), dm=lambda t, channel=None: (dms.append(t), {"ts": "1"})[1],
                            launcher=lambda w: launched.append(w["id"]))
        return dms, launched

    def open_watch(self, **extra):
        rec = dict(self.record, status="open", created=self.t0 - 86400 * 3, **extra)
        rec.pop("pending")
        rec.update(source="command", target={"cmd": ["/bin/true"]}, baseline={}, every=300, expires=self.t0 + 86400 * 9,
                   what="a test", fails=0, last_error="", last_check=0)
        watch.save(rec)
        return rec

    def test_a_normal_interval_leaves_no_gap(self):
        watch.save_sweep_state({"last_sweep": self.t0 - 300})
        with patch.object(watch, "now", return_value=self.t0):
            self.assertEqual(watch.note_sweep_gap(), {})
        self.assertEqual(watch.sweep_state()["last_sweep"], self.t0)

    def test_the_first_sweep_after_a_long_silence_records_from_to_and_the_restart(self):
        last, boot = self.t0 - 41 * 3600, self.t0 - 40 * 3600
        watch.save_sweep_state({"last_sweep": last})
        with patch.object(watch, "now", return_value=self.t0), patch.object(watch, "boot_time", return_value=boot):
            gap = watch.note_sweep_gap()
        self.assertEqual((gap["from"], gap["to"], gap["restarted"]), (last, self.t0, boot))
        text = watch.gap_text(gap)
        self.assertIn("41 hours", text)
        self.assertIn("it restarted at", text)
        self.assertIn(time.strftime("%a %b %d %H:%M", time.localtime(last)), text)
        self.assertIn(time.strftime("%a %b %d %H:%M", time.localtime(self.t0)), text)
        # the next normal sweep keeps the gap on record for the notice window, and drops it afterwards
        with patch.object(watch, "now", return_value=self.t0 + 300):
            self.assertEqual(watch.note_sweep_gap()["from"], last)
        later = self.t0 + watch.GAP_NOTE_WINDOW + 600
        watch.save_sweep_state(dict(watch.sweep_state(), last_sweep=later - 300))
        with patch.object(watch, "now", return_value=later):
            self.assertEqual(watch.note_sweep_gap(), {})

    def test_a_sleep_without_a_restart_is_not_called_a_restart(self):
        watch.save_sweep_state({"last_sweep": self.t0 - 3 * 3600})
        with patch.object(watch, "now", return_value=self.t0), patch.object(watch, "boot_time", return_value=self.t0 - 86400):
            gap = watch.note_sweep_gap()
        self.assertNotIn("restarted", gap)
        self.assertNotIn("restarted", watch.gap_text(gap))

    def test_gap_minutes_in_config_raises_the_threshold(self):
        watch.save_config({"gap_minutes": 300})
        watch.save_sweep_state({"last_sweep": self.t0 - 3 * 3600})
        with patch.object(watch, "now", return_value=self.t0):
            self.assertEqual(watch.note_sweep_gap(), {})

    def test_a_watch_that_fires_on_the_catch_up_carries_the_note_everywhere(self):
        self.open_watch(source="command")
        watch.save_sweep_state({"last_sweep": self.t0 - 41 * 3600})
        w = watch.load(self.record["id"])
        w["pending"] = {"changes": ["a reply arrived"], "at": self.t0}
        with patch.object(watch, "now", return_value=self.t0):
            watch.note_sweep_gap()
            self.assertTrue(watch.gap_for(w, self.t0))
            w["pending"]["gap"] = watch.gap_for(w, self.t0)
        w.update(status="picking_up")
        w["orca"] = {}                       # not started in Orca: the read-only run and the notice
        watch.save(w)
        ran, dms = [], []
        with contextlib.redirect_stdout(io.StringIO()):
            watch.cmd_pickup(type("A", (), {"id": w["id"]})(), dm=lambda t, channel=None: (dms.append(t), {"ts": "1"})[1],
                             runner=lambda x: (ran.append(1), (True, "A write-up."))[1])
        done = watch.load(w["id"])
        self.assertIn("not checking watches", open(done["pickup_file"]).read())
        self.assertIn("may be older than it looks", open(done["pickup_file"]).read())
        self.assertTrue(any("41 hours" in d for d in dms), dms)
        self.assertEqual(len(dms), 1)

    def test_a_watch_made_after_the_gap_or_a_fire_long_after_it_gets_no_note(self):
        gap = {"from": self.t0 - 41 * 3600, "to": self.t0 - 3600}
        watch.save_sweep_state({"last_sweep": self.t0, "gap": gap})
        born_after = dict(self.record, created=self.t0 - 600)
        old = dict(self.record, created=self.t0 - 90 * 3600)
        self.assertEqual(watch.gap_for(born_after, self.t0), {})
        self.assertTrue(watch.gap_for(old, self.t0))
        self.assertEqual(watch.gap_for(old, self.t0 + watch.GAP_NOTE_WINDOW + 3600), {})

    def test_the_sweep_records_the_gap_in_its_log_and_never_fails_on_a_bad_state_file(self):
        with open(watch.state_path(), "w") as f:
            f.write("{not json")
        self.sweep(self.t0)
        self.assertEqual(watch.sweep_state()["last_sweep"], self.t0)
        self.sweep(self.t0 + 5 * 3600)
        self.assertIn("sweep resumed after", open(watch.LOG).read())

    # ---- the wake waits for Orca
    def test_orca_down_defers_the_wake_with_no_write_up_and_no_message(self):
        w, ran, dms = self.fire(orca_up=False)
        self.assertFalse(ran)
        self.assertEqual(dms, [])
        self.assertEqual(w["status"], "picking_up")
        self.assertTrue(w["orca_wait_until"] > time.time())
        self.assertEqual(w["pending"]["changes"], ["a reply arrived"])
        self.assertIn(watch.ORCA_NOT_READY, w["orca_wake_failed"])
        self.assertTrue(any(c[:1] == ["open"] for c in self.orca_log()), "Orca should have been opened")
        self.assertEqual(self.sends(), [])

    def test_orca_that_opens_during_the_wait_is_woken_in_the_same_run(self):
        w, ran, dms = self.fire(orca_up=False, open_starts_orca=True)
        self.assertTrue(w.get("woke_orca"))
        self.assertFalse(ran)
        self.assertEqual(len(self.sends()), 1)
        self.assertNotIn("orca_wait_until", w)
        self.assertEqual(dms, [])                          # told only if the session needs them
        self.assertIn("await_report", w)

    def test_orca_up_on_the_next_sweep_is_woken_then(self):
        rec = dict(self.record)
        watch.save(rec)
        self.set_orca(orca_up=False, places=IDLE)
        with contextlib.redirect_stdout(io.StringIO()):
            watch.cmd_pickup(type("A", (), {"id": rec["id"]})(), dm=lambda *a, **k: self.fail("no message while waiting"),
                             runner=lambda w: self.fail("no read-only run while waiting"))
        w = watch.load(rec["id"])
        self.assertEqual(w["status"], "picking_up")
        # a sweep before the retry time leaves it; one after relaunches the pickup
        launched = []
        with patch.object(watch, "pid_is_waiter", return_value=False):
            watch.sweep_one(w, None, {"pickups": 0}, lambda x: launched.append(x["id"]))
            self.assertEqual(launched, [])
            w["pickup_started"] = time.time() - watch.ORCA_RETRY_AFTER - 5
            watch.save(w)
            watch.sweep_one(w, None, {"pickups": 0}, lambda x: launched.append(x["id"]))
        self.assertEqual(launched, [rec["id"]])
        # Orca is up now
        self.set_orca(orca_up=True, places=IDLE)
        dms = []
        with contextlib.redirect_stdout(io.StringIO()):
            watch.cmd_pickup(type("A", (), {"id": rec["id"]})(), dm=lambda t, channel=None: (dms.append(t), {"ts": "1"})[1],
                             runner=lambda w: self.fail("woken, not written up"))
        w = watch.load(rec["id"])
        self.assertTrue(w.get("woke_orca"))
        self.assertEqual(w["status"], "picked_up")
        self.assertNotIn("orca_wait_until", w)
        self.assertEqual(dms, [])                          # told only if the session needs them
        self.assertIn("await_report", w)
        self.assertEqual(len(self.sends()), 1)

    def test_after_the_deadline_the_write_up_and_one_notice_happen(self):
        rec = dict(self.record, orca_wait_until=time.time() - 5)
        w, ran, dms = self.fire(record=rec, orca_up=False)
        self.assertTrue(ran)
        self.assertEqual(w["status"], "picked_up")
        self.assertNotIn("orca_wait_until", w)
        self.assertEqual(len(dms), 1)
        self.assertIn(watch.ORCA_NOT_READY, w["orca_wake_failed"])

    def test_orca_autostart_false_waits_without_opening_it(self):
        watch.save_config({"orca_autostart": False})
        w, ran, _ = self.fire(orca_up=False)
        self.assertFalse(ran)
        self.assertEqual(w["status"], "picking_up")
        self.assertFalse(any(c[:1] == ["open"] for c in self.orca_log()))

    def test_orca_wait_minutes_sets_the_deadline(self):
        watch.save_config({"orca_wait_minutes": 3})
        w, _, _ = self.fire(orca_up=False)
        self.assertTrue(abs(w["orca_wait_until"] - (time.time() + 180)) < 30)

    def test_the_deadline_is_set_once_not_pushed_back_by_each_try(self):
        until = time.time() + 600
        w, ran, _ = self.fire(record=dict(self.record, orca_wait_until=until), orca_up=False)
        self.assertEqual(w["orca_wait_until"], until)

    def test_an_agent_service_still_loading_is_looked_at_again_before_the_chat_counts_as_gone(self):
        loading = [(None, "agent_unknown"), (IDLE, "")]
        with patch.object(watch, "_chat_show", side_effect=loading) as show:
            w, ran, _ = self.fire()
        self.assertTrue(w.get("woke_orca"))
        self.assertEqual(show.call_count, 2)
        with patch.object(watch, "_chat_show", side_effect=[(None, "")] * watch.ORCA_SETTLE_TRIES):
            w, ran, dms = self.fire()
        self.assertFalse(ran)                                   # not gone: deferred, not written up
        self.assertEqual((w["status"], dms), ("picking_up", []))
        self.assertIn("chat service did not answer", w["orca_wake_failed"])

    def test_status_shapes(self):
        o = {"bin": self.orca}
        for state, up in [({"orca_up": True}, True), ({"orca_up": False}, False),
                          ({"orca_up": False, "status_error": True}, False)]:
            self.set_orca(**state)
            self.assertEqual(watch.orca_up(o), up, state)
        with patch.object(watch, "_orca", return_value=None):
            self.assertFalse(watch.orca_up(o))
        with patch.object(watch, "_orca", return_value={"app": {"running": True}, "runtime": {"state": "starting"}}):
            self.assertFalse(watch.orca_up(o))
        with patch.object(watch, "_orca", return_value={"app": {"running": True}, "runtime": {"reachable": True, "state": "ready"}}):
            self.assertTrue(watch.orca_up(o))

    # ---- Orca up, but it lost the chat in the restart
    def test_a_chat_orca_no_longer_knows_is_resumed_by_conversation_in_its_workspace(self):
        self.rpc.return_value = {"ok": True, "result": {"terminal": {"handle": "term_new-001", "agentSessionDisposition": "created"}}}
        with patch.object(watch, "_orca_type", return_value=(True, "")) as typed:
            w, ran, dms = self.fire(chat_gone=True)
        self.assertTrue(w.get("woke_orca"), w.get("orca_wake_failed"))
        self.assertFalse(ran)
        method, params = self.rpc.call_args[0][0], self.rpc.call_args[0][1]
        self.assertEqual(method, "terminal.ensureAgentSession")
        self.assertEqual(params["providerSession"], {"key": "session_id", "id": CONV})
        self.assertEqual(params["worktree"], "id:" + WS)
        self.assertEqual(w["orca"]["terminal"], "term_new-001")
        self.assertNotIn("chat", w["orca"])
        typed.assert_called_once()
        self.assertEqual(self.sends(), [])
        self.assertEqual(dms, [])                          # told only if the session needs them
        self.assertIn("await_report", w)

    def test_a_chat_that_cannot_be_resumed_falls_back_to_the_write_up(self):
        w, ran, dms = self.fire(chat_gone=True)          # no Orca answer to the resume
        self.assertTrue(ran)
        self.assertIn("no longer knows", w["orca_wake_failed"])
        self.assertEqual(len(dms), 1)

    # ---- the heartbeat
    def test_setup_health_passes_the_timeout_and_grace_and_checks_them(self):
        seen = []

        def fake_http(url, body=None, hdr=None, **k):
            seen.append(body)
            return {"update_url": "https://example.invalid/u", "ping_url": "https://example.invalid/p", "name": "x"}
        with patch.object(watch.S, "read_env_value", return_value="k"), patch.object(watch.S, "http_json", fake_http):
            code, out = self.command("setup-health", "--grace", "600")
            self.assertEqual(code, 0, out)
            self.assertEqual((seen[0]["timeout"], seen[0]["grace"]), (900, 600))
            self.assertIn("25 minutes", out)
            code, out = self.command("setup-health")
            self.assertEqual((seen[2]["timeout"], seen[2]["grace"]), (900, 7200))
            code, out = self.command("setup-health", "--timeout", "60")
            self.assertEqual(code, 1)
            self.assertEqual(len(seen), 4)

    def test_every_sweep_pings_even_with_no_watches(self):
        watch.save_config({"health_ping_url": "https://example.invalid/ping"})
        urls = []
        with patch.object(watch.S, "http_json", lambda url, *a, **k: urls.append(url)):
            self.sweep(self.t0)
        self.assertEqual(urls, ["https://example.invalid/ping"])


# The inherited wake tests live in test_chat_wake; only the helpers and setUp are reused here.
for _name in unittest.TestLoader().getTestCaseNames(base.ChatWakeTests):
    setattr(RestartTests, _name, None)


if __name__ == "__main__":
    unittest.main()
