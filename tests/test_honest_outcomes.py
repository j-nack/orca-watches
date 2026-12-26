"""What a watch says about itself: a read that failed is never "nothing changed", an ended watch says so, and the
notice leads with the ask. No network, no real Orca."""
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_no_waiter as base  # noqa: E402
from test_chat_wake import IDLE, REAL_INSTALL, watch  # noqa: E402

S = watch.S
DAY = 86400
os.environ["WATCH_CLAUDE_JSON"] = os.devnull       # never start this Mac's own connectors from a test


class Shaky(base.Fake):
    """The fake source, but its reads fail while `down` is set."""
    down = False

    def snapshot(self):
        if Shaky.down:
            raise S.SourceError("HTTP 400 from oauth2.googleapis.com: invalid_grant")
        return super().snapshot()


class HonestOutcomeTests(base.NoWaiterTests):
    def setUp(self):
        super().setUp()
        Shaky.down = False
        p = patch.dict(S.SOURCES, {"fake": Shaky})
        p.start()
        self.addCleanup(p.stop)

    def open_watch(self, **kw):
        rec = dict(self.record, status="open", source="fake", target={"task": "t"}, baseline={"v": 1}, every=300,
                   label="Acme: gate repair", created=time.time() - 14 * DAY, expires=time.time() + DAY)
        rec.pop("pending")
        rec.update(kw)
        watch.save(rec)
        return rec["id"]

    def terminal_watch(self, **kw):
        """A watch no chat can be woken for, so the person is messaged."""
        return self.open_watch(orca={}, **kw)

    # ---- 6: could not read is not "nothing changed"
    def test_a_failed_read_at_the_deadline_keeps_trying_for_a_day(self):
        Shaky.down = True
        wid = self.terminal_watch(expires=time.time() - 60)
        _, dms = self.sweep()
        self.assertEqual((watch.load(wid)["status"], dms), ("open", []))
        Shaky.down = False
        base.Fake.value = 2                       # the reply that arrived meanwhile is still found
        self.sweep()
        self.assertEqual(watch.load(wid)["changes"], ["value changed"])

    def test_a_watch_that_never_recovers_says_it_was_not_checked(self):
        Shaky.down = True
        good = time.time() - 5 * DAY
        wid = self.terminal_watch(expires=time.time() - 25 * 3600, last_ok=good, fails=9, broken_notified=True, end_unread_at=time.time() - 25 * 3600)
        _, dms = self.sweep()
        self.assertEqual(watch.load(wid)["status"], "expired")
        self.assertEqual(len(dms), 1)
        self.assertNotIn("nothing changed", dms[0])
        self.assertIn("ended without a full check", dms[0])
        self.assertIn(watch.when(good), dms[0])
        self.assertEqual(watch.dashboard_row(watch.load(wid))["outcome"], "unchecked")

    def test_the_chat_is_told_the_same(self):
        Shaky.down = True
        wid = self.open_watch(expires=time.time() - 25 * 3600, last_ok=time.time() - 5 * DAY, fails=9,
                              broken_notified=True, end_unread_at=time.time() - 25 * 3600)
        self.sweep()
        line = self.sends()[0][self.sends()[0].index("--text") + 1]
        self.assertNotIn("no change", line)
        self.assertIn("could not be read", line)
        self.assertIn("ended without a full check", watch.load(wid)["changes"][0])

    def test_no_follow_up_while_the_source_cannot_be_read(self):
        Shaky.down = True
        due = dict(nudge_due=[time.time() - 60], nudge_days=[3], nudges_done=[])
        wid = self.terminal_watch(**due)
        self.assertEqual(self.sweep(), ([], []))
        self.assertEqual(watch.load(wid)["nudges_done"], [])
        Shaky.down = False                         # it runs after the next good read
        watch.save(dict(watch.load(wid), last_check=0))
        ran, _ = self.sweep()
        self.assertEqual((ran, watch.load(wid)["nudges_done"]), ([1], [1]))

    def test_a_good_read_is_dated(self):
        wid = self.terminal_watch()
        self.sweep()
        self.assertAlmostEqual(watch.load(wid)["last_ok"], time.time(), delta=30)

    def test_a_reply_found_while_the_follow_up_was_written_stops_the_follow_up(self):
        wid = self.terminal_watch(nudge_pending={"k": 1, "started": time.time()}, nudge_days=[3], nudge_due=[1])
        stale = watch.load(wid)
        watch.save(dict(stale, status="picked_up"))
        dms = []
        with contextlib.redirect_stdout(io.StringIO()):
            watch.finish_nudge(stale, True, "Draft follow-up\nHi", lambda t, channel=None: (dms.append(t), {"ts": "1"})[1])
        self.assertEqual(dms, [])

    # ---- 7 and 9: the ending is said, and news counts
    def test_the_wake_line_and_the_notice_say_the_watch_ended(self):
        self.assertIn("This watch has now ended.", watch._wake_text(self.record, "/x"))
        self.assertNotIn("has now ended", watch._wake_text(self.record, "/x", followup=True))
        _, _, dms = self.fire(places=[])
        self.assertIn("This watch has now ended.", dms[0])
        self.assertNotIn("Open Claude", dms[0])

    def test_news_they_asked_to_hear_is_reported(self):
        self.assertIn("news they asked to hear", watch._wake_text(self.record, "/x"))

    # ---- 10: the desktop notice
    def test_the_desktop_notice_keeps_the_whole_name_and_leads_with_the_ask(self):
        text = watch.dm_text("Acme: Riverside gate repair",
                             'New reply from Sam Lee: "Re: Gate repair quote" (message id 18c4000abc). Read it with your email tools.',
                             "The session that owns it has looked.", "approve the reply to Sam", "It is open in Orca.")
        self.assertNotIn("message id", text)
        self.assertNotIn("email tools", text)
        with patch.object(watch, "macos_notify", return_value=True) as shown:
            watch.desktop_send(text)
            self.assertEqual(shown.call_args.args, (
                "Acme: Riverside gate repair",
                'Needs you: approve the reply to Sam. New reply from Sam Lee: "Re: Gate repair quote"'))
            watch.desktop_send(watch.dm_text("Acme: x", "it changed", "Done.", "nothing", "here"))
            self.assertEqual(shown.call_args.args, ("Acme: x", "it changed"))
            watch.desktop_send("Test alert from Watches")
            self.assertEqual(shown.call_args.args[0], "Watches")

    # ---- 13: a broken source says where to fix it
    def test_a_broken_source_points_to_settings(self):
        Shaky.down = True
        self.terminal_watch(fails=5)
        _, dms = self.sweep()
        self.assertIn("Watches → Settings → Sources", dms[0])
        self.assertNotIn("Claude Code", dms[0])

    # ---- 8: one honest outcome per watch
    def test_each_ending_has_its_own_outcome(self):
        outcome = lambda w: watch.dashboard_row(w)["outcome"]  # noqa: E731
        w, _, _ = self.fire()
        self.assertEqual(outcome(w), "chat")
        told = dict(w)
        told.pop("await_report")
        self.assertEqual(outcome(told), "no_word")
        self.command("report", w["id"], "--handled")
        self.assertEqual(outcome(watch.load(w["id"])), "handled")
        asked = dict(told, report={"at": 5, "needs": "approve it"})
        self.assertEqual((outcome(asked), watch.dashboard_row(asked)["report_at"]), ("needs", 5))
        w, _, _ = self.fire(places=[dict(IDLE[0], state="working")])
        self.assertEqual(outcome(w), "waiting_chat")
        w, _, _ = self.fire(places=[])
        self.assertEqual((outcome(w), watch.dashboard_row(w)["wake_failed"]), ("written", "that Orca chat was closed"))
        self.assertEqual(outcome(dict(w, pickup_ok=False)), "unwritten")
        self.assertEqual(outcome(dict(w, status="picking_up")), "writing")
        self.assertEqual(outcome(dict(self.record, status="open")), "")
        w, _, _ = self.fire(record=dict(self.record, alert="quiet"))
        self.assertEqual(outcome(w), "woken")      # a quiet watch never asks for a report

    def test_a_new_change_clears_an_earlier_request(self):
        base.Fake.value = 2
        wid = self.terminal_watch(report={"at": 1, "needs": "send the draft"})
        self.sweep()
        self.assertEqual(watch.dashboard_row(watch.load(wid))["needs"], "")

    # ---- 12: the card
    def test_a_card_written_as_the_instructions_say_has_no_problems(self):
        text = Path(watch.__file__).resolve().parents[1].joinpath("INSTRUCTIONS.md").read_text()
        self.assertIn("--days", text)
        self.assertIn("--nudge-after", text)
        for h in watch.CARD_HEADINGS:
            self.assertIn(f"`## {h}`", text)
        self.assertEqual(watch.check_card("\n".join(f"## {h}\nx" for h in watch.CARD_HEADINGS)), [])

    # ---- 14: write-up models and Slack ids
    def test_only_agents_held_to_read_only_write_up(self):
        for spec, why in (("gemini:gemini-3-pro", "read-only"), ("opencode:x/y", "read-only"), ("grok:g", "read-only")):
            with patch.object(watch.subprocess, "run", side_effect=AssertionError("must not run")):
                ok, text = watch._run_pickup_spec(dict(self.record), spec)
            self.assertFalse(ok)
            self.assertIn(why, text)

    def test_custom_and_off_were_never_models(self):
        for saved in ("custom", "off", "none", ""):
            watch.save_config({"pickup_model": saved})
            with patch.object(watch, "_run_pickup_spec", return_value=(True, "x")) as run:
                watch.run_pickup_claude(dict(self.record))
            self.assertEqual(run.call_args.args[1], "sonnet", saved)

    def test_either_slack_id_serves_both_kinds_of_notice(self):
        for cfg, dest in (({"alerts_channel": "C1"}, "C1"), ({"slack_dm_user": "U1"}, "U1")):
            watch.save_config(dict(cfg, macos_notify=False))
            with patch.object(watch, "alert_bot_token", return_value="t"), \
                    patch.object(S, "read_env_value", return_value=""), \
                    patch.object(watch, "_post_slack_http", return_value=(200, {"ok": True, "ts": "1"})) as post:
                watch.tell_owner(dict(self.record), watch.slack_dm, "x")
                watch.slack_alert("y")
            self.assertEqual([c.args[1]["channel"] for c in post.call_args_list], [dest, dest])

    def test_your_own_script_is_never_swapped_for_the_shared_channel(self):
        watch.save_config({"alerts_channel": "C1", "notify_cmd": ["/x/mail-me"], "macos_notify": False})
        with patch.object(watch, "alert_bot_token", return_value="t"), patch.object(S, "read_env_value", return_value=""), \
                patch.object(watch, "_post_slack_http", side_effect=AssertionError("posted to the channel")), \
                patch.object(watch, "notify_cmd", return_value={"ts": "cmd"}) as mine:
            watch.tell_owner(dict(self.record), watch.slack_dm, "x")
        self.assertEqual(mine.call_count, 1)

    def test_a_sheet_watch_that_names_its_account_needs_no_default(self):
        class Login:
            def get(self, url):
                return {"spreadsheetId": "s"}
        self.open_watch(source="sheets", target={"spreadsheet": "s", "account": "ann@example.com"})
        with patch.object(S, "default_google", side_effect=S.SourceError("no default_google")), \
                patch.object(S.Sheets, "login", lambda self: Login()):
            self.assertEqual(watch.check_sheets(), {"spreadsheetId": "s"})

    def test_sources_never_set_up_are_not_failures(self):
        with patch.object(S, "read_env_value", return_value=""), patch.object(S, "google_logins", return_value={}), \
                patch.object(S, "gh_bin", return_value=""), patch.object(S, "mail_accounts", return_value={}):
            code, out = self.command("check-sources")
            self.assertEqual(code, 0)
            self.assertNotIn("FAIL", out)
            self.assertIn("Not set up: Email, ClickUp, Google Sheets, Google Drive, Slack", out)
            watch.save_config({"watch_allowed_tools": ["clickup"]})     # ticked, so a missing key is a failure
            code, out = self.command("check-sources")
            self.assertEqual(code, 1)
            self.assertIn("FAIL  ClickUp", out)

    def test_a_chat_that_answers_before_orca_confirms_the_wake_already_counts(self):
        """Orca is watched for some seconds after it takes the message; the chat may report meanwhile."""
        w = dict(self.record, status="picked_up", pickup_ok=False, orca_wake_failed="the chat is busy", session_told=5)
        for extra, word in (({"await_report": {"at": 6}}, "chat"), ({"report": {"at": 6, "needs": ""}}, "handled")):
            w = dict({k: v for k, v in w.items() if k != "await_report"}, **extra)
            self.assertEqual(watch.outcome(w), word)
            self.assertEqual(watch.dashboard_row(w)["wake_failed"], "")
        w = dict(self.record, status="picked_up", pickup_ok=True, orca_wake_failed="the chat is busy")
        self.assertEqual((watch.outcome(w), watch.dashboard_row(w)["wake_failed"]), ("written", "the chat is busy"))

    def test_every_source_can_be_started_without_naming_an_interval(self):
        for table in (watch.DEFAULT_EVERY, watch.TARGET_KEYS, watch.REQUIRED, watch.SOURCE_NAMES):
            self.assertEqual(set(S.SOURCES) - {"fake"} - set(table), set())
        with patch.object(S.GitHub, "snapshot", return_value={"comments": []}), self.chat_env():
            code, _ = self.command("start", "--source", "github", "--repo", "acme/app", "--issue", "7", "--label", "x")
        self.assertEqual((code, watch.all_watches()[0]["every"]), (0, 300))

    def test_a_default_address_with_no_google_sign_in_is_not_a_failure(self):
        with patch.object(S, "default_google", return_value="ann@example.com"), \
                patch.object(S, "read_env_value", return_value=""), patch.object(S, "google_logins", return_value={}), \
                patch.object(S, "gh_bin", return_value=""), patch.object(S, "mail_accounts", return_value={}):
            code, out = self.command("check-sources")
        self.assertNotIn("FAIL  Google", out)
        self.assertRegex(out, "Not set up: .*Google Sheets, Google Drive")

    def test_a_sheet_deleted_after_its_watch_ended_is_not_a_failure(self):
        asked = []

        class Login:
            def __init__(self, *a):
                pass

            def token(self):
                return "t"

            def get(self, url):
                asked.append(url)
                raise S.SourceError("HTTP 404 from sheets.googleapis.com")

        with patch.object(S, "GoogleLogin", Login), patch.object(S, "default_google", return_value="ann@example.com"), \
                patch.object(S.Sheets, "login", lambda self: Login()):
            wid = self.open_watch(source="sheets", target={"spreadsheet": "gone"}, status="picked_up")
            self.assertIn("the sign-in works", watch.check_sheets())
            self.assertEqual(asked, [])
            watch.save(dict(watch.load(wid), status="open"))
            with self.assertRaises(S.SourceError):          # one still being watched is a real fault
                watch.check_sheets()

    # ---- 2: agents can find the instructions
    def test_install_puts_the_instructions_beside_the_engine(self):
        with tempfile.TemporaryDirectory() as d, patch.object(watch, "STABLE_DIR", d):
            REAL_INSTALL()
            self.assertTrue(os.path.exists(os.path.join(d, "INSTRUCTIONS.md")))


class SourceTests(unittest.TestCase):
    """11: changes that were never seen."""

    def test_github_comments_past_the_first_hundred_are_read(self):
        def api(path):
            if "/comments?" not in path:
                return {"number": 7}
            page = int(path.partition("&page=")[2] or 1)
            n = {1: 100, 2: 3}.get(page, 0)
            return [{"id": page * 1000 + i, "body": "x", "user": {"login": "ann"}} for i in range(n)]
        with patch.object(S, "gh_api", api):
            self.assertEqual(len(S.GitHub({"repo": "a/b", "issue": "7"}).snapshot()["comments"]), 103)

    def test_an_older_baseline_of_the_first_hundred_does_not_make_old_comments_new(self):
        when = lambda i: "2026-12-01T00:00:00Z" if i < 130 else "2026-12-20T00:00:00Z"  # noqa: E731
        entry = lambda i: {"id": i, "body": "x", "user": {"login": "ann"}, "created_at": when(i), "submitted_at": when(i)}  # noqa: E731

        def api(path):
            if "/comments?" not in path and "/reviews?" not in path:
                return {"number": 7, "pull_request": {}}  if "/issues/" in path else {}
            page = int(path.partition("&page=")[2] or 1)
            return [entry(i) for i in range(131)][(page - 1) * 100:page * 100]
        with patch.object(S, "gh_api", api):
            new = S.GitHub({"repo": "a/b", "issue": "7"}).snapshot()
        old = {k: [{n: v for n, v in c.items() if n != "at"} for c in new[k]][:100]
               if k in ("comments", "reviews", "review_comments") else new[k] for k in new}
        w = {"source": "github", "target": {"repo": "a/b", "issue": "7"}, "opts": {"rule": "comment"}, "created": 1797300000}
        with patch.object(S.GitHub, "me", return_value="me"):
            self.assertEqual(len([x for x in watch.source_of(w).changes(old, new) if x.startswith("New comment")]), 1)

    def test_a_thread_too_long_to_read_is_an_error_not_silence(self):
        api = lambda path: [{"id": 1}] * 100 if "/comments?" in path else {"number": 7}  # noqa: E731
        with patch.object(S, "gh_api", api), self.assertRaises(S.SourceError):
            S.GitHub({"repo": "a/b", "issue": "7"}).snapshot()

    def test_long_slack_threads_are_read_to_the_end(self):
        def http(url, headers=None, **kw):
            if "cursor=next1" in url:
                return {"ok": True, "messages": [{"ts": "2", "user": "U2", "text": "late"}]}
            return {"ok": True, "messages": [{"ts": "1", "user": "U2", "text": "a"}], "has_more": True,
                    "response_metadata": {"next_cursor": "next1"}}
        with patch.object(S, "http_json", http), patch.object(S, "read_env_value", return_value="t"):
            self.assertEqual(set(S.Slack({"channel": "C", "thread": "1"}).snapshot()["msgs"]), {"1", "2"})

    def test_your_own_slack_message_does_not_end_the_watch(self):
        new = {"msgs": {"5.0": {"user": "UME", "bot": False, "text": "hi"}}}
        with patch.object(S, "read_env_value", return_value=""), \
                patch.object(S, "local_config", return_value={"slack_dm_user": "UME"}):
            self.assertEqual(S.Slack({"channel": "C"}).changes({"msgs": {}}, new), [])

    def test_a_bounce_fires_and_an_auto_reply_does_not(self):
        def fires(sender, subject, auto=True):
            m = {"id": "m2", "sender": sender, "subject": subject, "internal_ms": 9, "labels": [], "auto": auto}
            with patch.object(S, "own_emails", return_value=set()):
                return S.Gmail({"account": "me@x.com", "thread": "t", "after_ms": 1}).changes({}, {"messages": [m]})
        for sender, subject in (("mailer-daemon@googlemail.com", "Delivery Status Notification (Failure)"),
                                ("postmaster@acme.com", "Undeliverable: Gate repair")):
            self.assertEqual(fires(sender, subject), [
                f'Your email was not delivered: "{subject}". Check the address and send it again.'])
        for sender, subject in (("mailer-daemon@googlemail.com", "Delivery Status Notification (Delay)"),
                                ("ann@acme.com", "Out of office"), ("ann@acme.com", "Automatic reply: Gate")):
            self.assertEqual(fires(sender, subject), [])
        # A person writing about returned mail is a reply, not a bounce.
        self.assertNotIn("not delivered", " ".join(fires("ann@acme.com", "Returned mail for tenant 12", auto=False)))
        self.assertTrue(fires("ann@acme.com", "Returned mail for tenant 12", auto=False))


if __name__ == "__main__":
    unittest.main()
