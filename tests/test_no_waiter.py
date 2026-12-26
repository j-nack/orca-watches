"""No waiter runs in an Orca chat, no waiter outlives 110 minutes, and the sweep alone wakes the chat. Fake orca."""
import contextlib
import io
import time
import unittest
from unittest.mock import patch

from test_chat_wake import CHAT, IDLE, ChatWakeTests as Base, watch


class Fake(watch.S.Source):
    """A source whose value the test sets."""
    name = "fake"
    value = 1

    def what(self):
        return "a test value"

    def snapshot(self):
        return {"v": Fake.value}

    def changes(self, base, new):
        return [] if base == new else ["value changed"]


class NoWaiterTests(Base):
    def setUp(self):
        super().setUp()
        Fake.value = 1
        for target, extra in ((watch.S.SOURCES, {"fake": Fake}), (watch.TARGET_KEYS, {"fake": ("task",)}),
                              (watch.REQUIRED, {"fake": lambda t: True}), (watch.DEFAULT_EVERY, {"fake": 300})):
            p = patch.dict(target, extra)
            p.start()
            self.addCleanup(p.stop)

    def start(self, *extra):
        return self.command("start", "--source", "fake", "--task", "t1", "--label", "x", *extra)

    def sweep(self):
        """One sweep whose launcher runs the pickup here, as the detached one would."""
        ran, dms = [], []
        dm = lambda t, channel=None: (dms.append(t), {"ts": "1"})[1]  # noqa: E731
        pick = lambda x: watch.cmd_pickup(type("A", (), {"id": x["id"]})(), dm=dm,  # noqa: E731
                                          runner=lambda w: (ran.append(1), (True, "A write-up"))[1])
        with contextlib.redirect_stdout(io.StringIO()):
            watch.cmd_sweep(type("A", (), {})(), dm=dm, launcher=pick)
        return ran, dms

    def test_start_in_a_chat_leaves_no_waiter_and_the_sweep_wakes_the_chat(self):
        with self.chat_env():
            code, out = self.start()
        w = watch.all_watches()[0]
        self.assertEqual((code, w["status"], w["waiter_pid"]), (0, "open", 0))
        self.assertIn("NO WAITER NEEDED", out)
        Fake.value = 2
        w["last_check"] = 0
        watch.save(w)
        ran, _ = self.sweep()
        w = watch.load(w["id"])
        self.assertTrue(w.get("woke_orca"))
        self.assertEqual(ran, [])
        self.assertEqual([s[2] for s in self.sends()], ["orca_session_id:" + CHAT])

    def test_resume_in_a_chat_starts_no_waiter(self):
        with self.chat_env():
            self.start()
            wid = watch.all_watches()[0]["id"]
            code, out = self.command("resume", wid)
        self.assertEqual((code, watch.load(wid)["waiter_pid"]), (0, 0))
        self.assertIn("NO WAITER NEEDED", out)

    def test_outside_a_chat_the_waiter_ends_itself_at_110_minutes(self):
        clock, slept = {"t": time.time()}, []

        def sleep(s):
            slept.append(s)
            clock["t"] += max(s, 1)
        with patch.object(watch, "now", lambda: clock["t"]), patch.object(watch.time, "sleep", sleep):
            code, out = self.start()
        w = watch.all_watches()[0]
        self.assertEqual(code, 0)
        self.assertAlmostEqual(sum(slept), 6600, delta=30)      # the start also reads the real clock
        self.assertIn("Do not restart it", out)
        self.assertEqual((w["status"], w["waiter_pid"]), ("open", 0))

    def test_a_busy_chat_is_tried_again_each_sweep_then_woken_with_no_write_up(self):
        for state, minutes in (("working", 60), ("waiting", 20), ("blocked", 20)):
            with self.subTest(state=state):
                w, ran, dms = self.fire(places=[dict(IDLE[0], state=state)])
                self.assertFalse(ran)
                self.assertEqual((dms, self.sends(), w["status"]), ([], [], "picking_up"))
                self.assertTrue(abs(w["orca_wait_until"] - time.time() - minutes * 60) < 30)
                self.set_orca(places=IDLE)
                self.assertEqual(self.sweep(), ([], []))          # too soon for a second try
                self.assertEqual(self.sends(), [])
                watch.save(dict(watch.load(w["id"]), pickup_started=time.time() - watch.ORCA_RETRY_AFTER - 5))
                ran, _ = self.sweep()
                w = watch.load(w["id"])
                self.assertTrue(w.get("woke_orca"))
                self.assertEqual((ran, len(self.sends())), ([], 1))
                self.assertNotIn("orca_wait_until", w)

    def test_the_last_day_wakes_the_chat_and_retries_when_busy(self):
        for state, extra, status, sends, dms in (("done", {}, "expired", 1, 0), ("working", {}, "picking_up", 0, 0),
                                                 ("working", {"orca_wait_until": time.time() - 5}, "expired", 0, 1)):
            with self.subTest(state=state, extra=extra):
                rec = dict(self.record, status="open", source="fake", target={"task": "t"}, baseline={"v": 1},
                           expires=time.time() - 5, every=300, **extra)
                rec.pop("pending")
                watch.save(rec)
                self.set_orca(places=[dict(IDLE[0], state=state)])
                ran, sent = self.sweep()
                self.assertEqual((ran, watch.load(rec["id"])["status"], len(self.sends()), len(sent)),
                                 ([], status, sends, dms))

    def test_a_chat_still_busy_at_the_deadline_gets_the_write_up(self):
        w, ran, dms = self.fire(record=dict(self.record, orca_wait_until=time.time() - 5),
                                places=[dict(IDLE[0], state="working")])
        self.assertTrue(ran)
        self.assertEqual((w["status"], len(dms), self.sends()), ("picked_up", 1, []))
        self.assertIn("busy", w["orca_wake_failed"])


del Base          # the shared tests run in their own file

if __name__ == "__main__":
    unittest.main()
