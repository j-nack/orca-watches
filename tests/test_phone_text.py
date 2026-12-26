"""What a phone gets: three short plain lines, never a raw change, a path or an id. No network, no real texts."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_no_waiter as base  # noqa: E402
from test_chat_wake import watch  # noqa: E402

RAW = "Command output changed (- before, + now):\n- a | 1\n+ a | 2"


class PhoneTextTests(base.NoWaiterTests):
    def setUp(self):
        super().setUp()
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        p = patch.object(watch, "OUTBOX", os.path.join(d.name, "outbox"))
        p.start()
        self.addCleanup(p.stop)

    def sent_by(self, key, script, text, code=0):
        """The last argument `script` was run with."""
        watch.save_config({key: [script], "macos_notify": False})
        ran = []

        def run(argv, **kw):
            ran.append(argv[-1])
            return subprocess.CompletedProcess(argv, code, "", "no")
        with patch.object(watch.subprocess, "run", run):
            (watch.phone_send if key == "phone_cmd" else watch.notify_cmd)(text)
        return ran[-1]

    def notice(self, happened, **kw):
        return watch.dm_text("Acme: gate quote", happened, "Wrote it up.", kw.pop("waiting", "nothing"), "Open /Users/me/x.md", **kw)

    def test_a_phone_gets_three_plain_lines(self):
        text = self.notice("Sam approved the quote", waiting="pick an install day", next_step="Reply to Sam")
        want = "Acme: gate quote: Sam approved the quote\nReply to Sam\nNeeds you: pick an install day"
        self.assertEqual(self.sent_by("phone_cmd", "/x/send", text), want)
        self.assertEqual(self.sent_by("notify_cmd", "/x/imessage.sh", text), want)

    def test_a_raw_change_never_reaches_a_phone(self):
        want = "Acme: gate quote: something changed.\nCheck it when you're at your computer."
        self.assertEqual(self.sent_by("phone_cmd", "/x/send", self.notice(RAW)), want)
        self.assertEqual(self.sent_by("phone_cmd", "/x/send", "see /Users/me/file.md"),
                         "A watch: something changed.\nCheck it when you're at your computer.")

    def test_a_script_that_is_not_a_phone_gets_the_whole_notice(self):
        text = self.notice("Sam approved the quote")
        self.assertEqual(self.sent_by("notify_cmd", "/x/mail-me.sh", text), str(text))

    def test_the_write_up_words_the_text(self):
        body = "## Phone text\n- Sam approved the quote.\n- The date is open.\n- Needs you: pick a day.\n\n## What changed\nLong."
        self.assertEqual(watch.pickup_phone_text(self.record, "Acme", [RAW], body, True),
                         "Sam approved the quote.\nThe date is open.\nNeeds you: pick a day.")
        self.assertEqual(watch.pickup_phone_text(self.record, "Acme", [RAW], body, False), "")

    def test_your_own_translator_words_its_commands_changes(self):
        watch.save_config({"phone_translators": [{"match": "bin/offers", "cmd": ["/x/words"]}]})
        w = dict(self.record, target={"cmd": ["/y/bin/offers", "--all"]}, baseline={"out": "old"})
        with patch.object(watch.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "Two offers left.\n", "")) as run:
            self.assertEqual(watch.run_translator(w, ["x"]), "Two offers left.")
            self.assertEqual(json.loads(run.call_args.kwargs["input"])["old"], "old")
            self.assertEqual(watch.run_translator(dict(w, target={"cmd": ["/y/other"]}), ["x"]), "")

    def test_a_text_that_could_not_go_waits_and_is_tried_three_times_at_most(self):
        self.sent_by("notify_cmd", "/x/imessage.sh", self.notice("Sam approved"), code=1)
        self.assertEqual(len(os.listdir(watch.OUTBOX)), 1)
        with patch.object(watch, "_notify_send", side_effect=watch.S.SourceError("no")) as send:
            for _ in range(5):
                watch.outbox_drain()
        self.assertEqual(send.call_count, 3)
        self.assertEqual(os.listdir(watch.OUTBOX), [])
        watch.outbox_add("hello")
        with patch.object(watch, "_notify_send") as send:
            self.assertEqual([watch.outbox_drain(), watch.outbox_drain()], [1, 0])
        send.assert_called_once_with("hello")

    def test_a_script_that_ran_out_of_time_is_not_run_again(self):
        watch.save_config({"notify_cmd": ["/x/imessage.sh"]})
        with patch.object(watch.subprocess, "run", side_effect=subprocess.TimeoutExpired("x", 60)):
            with self.assertRaises(watch.S.SourceError):
                watch.notify_cmd("hello")
        self.assertFalse(os.path.exists(watch.OUTBOX))


if __name__ == "__main__":
    unittest.main()
