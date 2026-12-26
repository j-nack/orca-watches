"""Who is told, when: the alert levels, and the report a woken session owes. No network, no real Orca."""
import contextlib
import importlib.util
import io
import json
import os
import time
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("test_chat_wake", Path(__file__).with_name("test_chat_wake.py"))
base = importlib.util.module_from_spec(spec)
spec.loader.exec_module(base)
watch, IDLE = base.watch, base.IDLE


class AlertLevelTests(base.ChatWakeTests):
    def config(self, **kw):
        with open(watch.CONFIG, "w") as f:
            json.dump(kw, f)

    def rec(self):
        return watch.load(self.record["id"])

    def age(self, seconds):
        w = self.rec()
        w["await_report"]["at"] = time.time() - seconds
        watch.save(w)

    def check(self, state="done", fail=None, **orca):
        self.set_orca(places=[dict(IDLE[0], state=state)], **orca)
        sent = []

        def dm(text, channel=None):
            if fail:
                raise fail
            sent.append(text)
            return {"ts": "1"}
        if self.rec().get("await_report"):
            watch.check_report(self.rec(), dm)
        return sent

    def report(self, *args):
        sent = []
        a = type("A", (), {"id": self.record["id"], "needs": "", "handled": False, **dict(args)})()
        with contextlib.redirect_stdout(io.StringIO()) as out:
            code = watch.cmd_report(a, dm=lambda t, channel=None: (sent.append(t), {"ts": "1"})[1])
        return code, sent, out.getvalue()

    # ---- which level applies
    def test_the_watch_beats_the_setting_and_a_bad_value_is_the_default(self):
        for own, usual, want in ((None, None, "needed"), (None, "always", "message"), ("quiet", "always", "quiet"),
                                 ("loud", "message", "message"), (None, "loud", "needed"), (None, 7, "needed")):
            with self.subTest(own=own, usual=usual):
                self.config(**({"alert_default": usual} if usual is not None else {}))
                self.assertEqual(watch.alert_level({"alert": own} if own else {}), want)

    def test_each_level_on_a_woken_chat(self):
        for level, notices, owed in (("needed", 0, True), ("always", 1, True), ("message", 1, True), ("quiet", 0, False)):
            with self.subTest(level=level):
                w, ran, dms = self.fire(record=dict(self.record, alert=level))
                self.assertTrue(w.get("woke_orca"))
                self.assertEqual((len(dms), "await_report" in w), (notices, owed))
                text = self.sends()[-1][self.sends()[-1].index("--text") + 1]
                self.assertEqual(" report " in text, level != "quiet")

    def test_no_chat_to_wake_tells_the_person_unless_quiet(self):
        for level, notices in (("needed", 1), ("always", 1), ("message", 1), ("quiet", 0)):
            with self.subTest(level=level):
                w, ran, dms = self.fire(record=dict(self.record, alert=level), places=[])
                self.assertTrue(ran)
                self.assertEqual(len(dms), notices)
                self.assertNotIn("await_report", w)

    def test_only_an_explicit_firing_can_text(self):
        for level in ("needed", "always", "message", "quiet", None):
            for firing in (True, False):
                with self.subTest(level=level, firing=firing), patch.object(watch, "slack_dm", return_value={"ts": "1"}) as dm:
                    self.config(alert_default="always")
                    watch.tell_owner(dict(self.record, alert=level), watch.slack_dm, "x", firing=firing)
                    if level == "quiet":
                        dm.assert_not_called()
                    else:
                        self.assertEqual(dm.call_args.kwargs["phone"], level == "always" and firing)
                    dm.reset_mock()
                    watch.tell_owner(dict(self.record, pickup="none", alert=level), watch.slack_dm, "x", firing=firing)
                    dm.assert_not_called()

    def test_legacy_phone_fallback_cannot_bypass_opt_in_or_double_text(self):
        for argv in (["/fake/notify-imessage.sh"], ["/usr/bin/osascript", "/fake/imessage.applescript"],
                     ["/fake/send-sms"], ["/fake/quo.sh"], ["/fake/discord"]):
            for configured in (True, False):
                with self.subTest(argv=argv, configured=configured), \
                        patch.object(watch, "phone_send", return_value=True) as phone, \
                        patch.object(watch, "notify_cmd", return_value={"ts": "custom"}) as custom, \
                        patch.object(watch, "desktop_send", return_value=True), \
                        patch.object(watch, "alert_bot_token", return_value=""), \
                        patch.object(watch.S, "read_env_value", return_value=""):
                    self.config(phone_cmd=["/fake/text"] if configured else [], notify_cmd=argv)
                    nonphone = argv == ["/fake/discord"]
                    watch.slack_dm("ordinary")
                    watch.slack_alert("read failure")
                    self.assertEqual(custom.call_count, 2 if nonphone else 0)
                    phone.assert_not_called()
                    watch.slack_dm("change", phone=True)
                    self.assertEqual(custom.call_count, 3 if nonphone else int(not configured))
                    self.assertEqual(phone.call_count, int(configured))

    def test_duplicate_custom_command_is_a_phone_route(self):
        self.assertTrue(watch.custom_is_phone({"notify_cmd": ["/fake/send"], "phone_cmd": ["/fake/send"]}))

    def test_waiter_notify_only_texts_once_on_delivery(self):
        args = type("A", (), dict(id=self.record["id"], happened="test", did="test", waiting="", where=""))()
        for status in ("open", "delivered", "expired", "picked_up"):
            with self.subTest(status=status), patch.object(watch, "slack_dm", return_value={"ts": "1"}) as dm, \
                    contextlib.redirect_stdout(io.StringIO()):
                watch.save(dict(self.record, status=status, alert="always"))
                self.assertEqual(watch.cmd_notify(args), 0)
                self.assertEqual(watch.cmd_notify(args), 0)
                self.assertEqual([c.kwargs["phone"] for c in dm.call_args_list], [status == "delivered", False])

    def test_pickup_texts_only_on_change_and_reports_do_not_repeat_it(self):
        args = type("A", (), dict(id=self.record["id"]))()
        for awake in (False, True):
            for ending in (False, True):
                with self.subTest(awake=awake, ending=ending), patch.object(watch, "slack_dm", return_value={"ts": "1"}) as dm, \
                        contextlib.redirect_stdout(io.StringIO()):
                    self.set_orca(places=IDLE if awake else [])
                    watch.save(dict(self.record, alert="always", ending=ending))
                    watch.cmd_pickup(args, runner=lambda w: (True, "summary"))
                    self.assertEqual([c.kwargs["phone"] for c in dm.call_args_list], [not ending])
                    if awake:
                        dm.reset_mock()
                        dm.side_effect = [RuntimeError("offline"), {"ts": "1"}]
                        for expected in (False, True):
                            w = self.rec()
                            self.assertEqual(watch.tell_or_keep(w, dm, w["await_report"], "review"), expected)
                        self.assertEqual([c.kwargs["phone"] for c in dm.call_args_list], [False, False])

    def test_agent_uses_the_watcher_for_delivery(self):
        for level in watch.ALERT_LEVELS:
            lines = watch.tell_lines(dict(self.record, alert=level), "", ["notify"])
            self.assertNotIn("PushNotification", " ".join(lines))
            self.assertEqual("notify" in lines, level != "quiet")

    def test_one_hundred_default_notices_never_text(self):
        self.config(phone_cmd=["/fake/sms"])
        with patch.object(watch, "phone_send", return_value=True) as phone, \
                patch.object(watch, "desktop_send", return_value=True) as desktop, \
                patch.object(watch, "alert_bot_token", return_value=""), \
                patch.object(watch.S, "read_env_value", return_value=""):
            for n in range(100):
                watch.tell_owner(dict(self.record, id=str(n)), watch.slack_dm, "Action required")
            self.assertEqual(desktop.call_count, 100)
            self.assertEqual(phone.call_count, 0)

    # ---- the report
    def test_handled_sends_nothing_then_or_later(self):
        self.fire()
        code, sent, _ = self.report(("handled", True))
        self.assertEqual((code, sent), (0, []))
        self.assertNotIn("await_report", self.rec())
        self.assertEqual(self.check(), [])

    def test_needs_tells_the_person_once_with_what_to_do(self):
        self.fire()
        code, sent, _ = self.report(("needs", "Approve the draft reply"))
        self.assertEqual((code, len(sent)), (0, 1))
        self.assertIn("Approve the draft reply", sent[0])
        self.assertNotIn("await_report", self.rec())
        self.assertEqual(self.rec()["report"]["needs"], "Approve the draft reply")

    def test_a_report_must_say_exactly_one_thing_about_a_real_watch(self):
        self.fire()
        for args in ((), (("needs", "x"), ("handled", True)), (("needs", "x"), ("id", "../../etc")),
                     (("needs", "x"), ("id", "deadbeef"))):
            with self.subTest(args=args):
                code, sent, _ = self.report(*args)
                self.assertEqual((code, sent), (1, []))
        self.assertIn("await_report", self.rec())

    def test_a_chat_that_reports_before_the_wake_returns_is_not_chased(self):
        real = watch.orca_wake

        def quick(*a, **k):
            out = real(*a, **k)
            self.report(("handled", True))
            return out
        with patch.object(watch, "orca_wake", quick):
            w, _, dms = self.fire()
        self.assertTrue(w.get("woke_orca"))
        self.assertNotIn("await_report", w)
        self.assertEqual(dms, [])

    def test_the_always_on_job_sends_what_the_session_reports(self):
        a = type("A", (), {"id": self.record["id"], "needs": "Approve it", "handled": False})()
        for loaded, direct in ((True, 0), (False, 1)):
            with self.subTest(loaded=loaded), patch.object(watch, "run_sweep_now", return_value=loaded), \
                    patch.object(watch, "slack_dm", return_value={"ts": "1"}) as dm:
                self.fire()
                with contextlib.redirect_stdout(io.StringIO()):
                    self.assertEqual(watch.cmd_report(a), 0)
                self.assertEqual(dm.call_count, direct)
                sent = self.check("working")                # due now, whatever the session is doing
                self.assertEqual(len(sent), 1 - direct)
                self.assertTrue(direct or "Approve it" in sent[0])
                self.assertEqual(self.check(), [])

    def test_a_report_during_a_sweep_starts_another(self):
        self.fire()
        kicks = []

        def sweep():
            kicks.append(1)
            if len(kicks) == 2:                          # the first was already under way and had passed this watch
                self.assertEqual(len(self.check("working")), 1)
            return True
        a = type("A", (), {"id": self.record["id"], "needs": "Approve it", "handled": False})()
        with patch.object(watch, "run_sweep_now", sweep), contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(watch.cmd_report(a), 0)
        self.assertEqual(len(kicks), 2)
        self.assertIn("TOLD", out.getvalue())

    def test_a_sandboxed_agent_is_told_what_happens_next(self):
        self.fire()
        with patch.object(watch, "save", side_effect=PermissionError(1, "Operation not permitted")):
            code, sent, out = self.report(("needs", "x"))
        self.assertEqual((code, sent), (1, []))
        self.assertIn("the watcher tells the person by itself", out)
        self.age(300)
        self.assertEqual(len(self.check()), 1)

    # ---- no report
    def test_silence_is_never_taken_as_handled(self):
        for state, age, notices in (("done", 60, 0), ("done", 300, 1), ("blocked", 300, 1), ("waiting", 300, 1),
                                    ("working", 300, 0), ("working", 3700, 1)):
            with self.subTest(state=state, age=age):
                self.fire()
                self.age(age)
                self.assertEqual(len(self.check(state)), notices)
                self.assertEqual("await_report" in self.rec(), not notices)
                self.assertEqual(self.check(state), [])          # once per firing

    def test_a_closed_chat_tells_the_person(self):
        self.fire()
        self.age(300)
        self.assertIn("closed", self.check(chat_gone=True)[0])

    def test_a_failed_notice_is_tried_again_then_given_up(self):
        self.fire()
        self.age(300)
        self.check(fail=RuntimeError("offline"))
        self.assertIn("offline", self.rec()["last_error"])
        self.assertEqual(len(self.check()), 1)
        self.fire()
        self.age(300)
        for _ in range(12):
            self.check(fail=RuntimeError("offline"))
        self.assertNotIn("await_report", self.rec())

    def test_terminal_agents_are_read_from_orcas_agent_list(self):
        w = {"id": "c0ffee01", "orca": {"terminal": "term_1"}}
        for state, want in (("working", "working"), ("blocked", "needs"), ("done", "done"), (None, "unknown")):
            agents = [{"paneKey": "t:l", "agentType": "codex", "state": state}] if state else []
            with self.subTest(state=state), patch.object(watch, "_orca_show", return_value={"tabId": "t", "leafId": "l"}), \
                    patch.object(watch, "_orca", return_value={"agents": agents}):
                self.assertEqual(watch.woken_state(w), want)

    def test_the_level_can_be_changed_on_a_running_watch(self):
        watch.save(dict(self.record, status="open"))
        self.command("alert", self.record["id"], "quiet")
        self.assertEqual(self.rec()["alert"], "quiet")
        self.command("alert", self.record["id"], "default")
        self.assertNotIn("alert", self.rec())


for name in dir(base.ChatWakeTests):                  # only this file's own tests, not the inherited ones
    if name.startswith("test_") and name not in vars(AlertLevelTests):
        setattr(AlertLevelTests, name, None)

if __name__ == "__main__":
    unittest.main()
