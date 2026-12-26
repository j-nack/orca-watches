"""Saved Google sign-ins (two folders, scope checks) and Google Chat. Run: python3 -m unittest discover -s tests"""
import contextlib
import io
import json
import os
import sys
import tempfile
import time
import unittest
import urllib.parse
from unittest import mock

os.environ.setdefault("WATCH_HOME", tempfile.mkdtemp())
os.environ["WATCH_NO_KEYCHAIN"] = "1"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engine"))
import sources as S  # noqa: E402
import setup_keys  # noqa: E402
import watch as W  # noqa: E402

A = "https://www.googleapis.com/auth/"
PLUGIN_SCOPES = [A + "drive", A + "chat.messages", A + "chat.spaces", A + "userinfo.email", "openid"]


class Base(unittest.TestCase):
    def setUp(self):
        self.usual, self.plugin = tempfile.mkdtemp(), tempfile.mkdtemp()
        self.cfg = {}
        for target, value in (("CRED_DIRS", [self.usual, self.plugin]), ("local_config", lambda: self.cfg),
                              ("mail_accounts", lambda: {})):
            p = mock.patch.object(S, target, value)
            p.start()
            self.addCleanup(p.stop)

    def save(self, folder, email, scopes=None):
        data = {"refresh_token": "r", "client_id": "i", "client_secret": "s", "token_uri": "https://t"}
        if scopes is not None:
            data["scopes"] = scopes
        with open(os.path.join(folder, email + ".json"), "w") as f:
            json.dump(data, f)


class SignIns(Base):
    def test_both_folders_and_scopes_decide_what_a_sign_in_serves(self):
        self.save(self.usual, "old@x.com")                       # no scope list: serves everything, as before
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        self.assertEqual(sorted(S.google_logins()), ["old@x.com", "work@x.com"])
        self.assertEqual(sorted(S.google_logins("gmail")), ["old@x.com"])
        self.assertEqual(sorted(S.google_logins("chat")), ["work@x.com"])   # no list: not proof of Chat
        self.assertIn("work@x.com", S.own_emails())

    def test_a_sign_in_without_gmail_does_not_take_over_an_inbox(self):
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        with mock.patch.object(S, "ComposioGmail") as composio:
            self.assertIs(S.mailbox("work@x.com"), composio.return_value)

    def test_the_second_folder_serves_what_the_first_cannot(self):
        self.save(self.usual, "work@x.com", [A + "gmail.readonly"])
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        self.assertEqual(S.GoogleLogin("work@x.com", "chat").path, os.path.join(self.plugin, "work@x.com.json"))
        self.assertEqual(S.GoogleLogin("work@x.com", "gmail").path, os.path.join(self.usual, "work@x.com.json"))

    def test_missing_access_is_said_plainly(self):
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        with self.assertRaisesRegex(S.SourceError, "does not include Gmail"):
            S.GoogleLogin("work@x.com", "gmail")

    def test_the_only_sign_in_is_the_default(self):
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        self.assertEqual(S.default_google("chat"), "work@x.com")
        self.save(self.usual, "old@x.com", PLUGIN_SCOPES)
        with self.assertRaisesRegex(S.SourceError, "default_google"):
            S.default_google("chat")
        self.cfg["default_google"] = "old@x.com"
        self.assertEqual(S.default_google("chat"), "old@x.com")

    def test_a_default_whose_sign_in_is_gone_gives_way_to_the_only_one_left(self):
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        self.cfg["default_google"] = "gone@x.com"
        self.assertEqual(S.default_google("drive"), "work@x.com")
        self.assertEqual(S.default_google("gmail"), "gone@x.com")     # may be an inbox read another way

    def test_chat_needs_to_know_who_you_are(self):
        self.save(self.plugin, "work@x.com", [A + "chat.messages.readonly", A + "chat.spaces.readonly"])
        self.assertEqual(S.google_logins("chat"), {})       # own messages could not be told apart

    def test_the_source_check_lists_spaces_only_when_the_sign_in_may(self):
        self.save(self.plugin, "work@x.com", [A + "chat.messages.readonly", "openid"])
        with mock.patch.object(S, "http_json", return_value={"access_token": "a"}) as http:
            W.check_chat("work@x.com")
        self.assertEqual([c.args[0] for c in http.call_args_list], ["https://t"])
        self.save(self.plugin, "all@x.com", PLUGIN_SCOPES)
        with mock.patch.object(S, "http_json", return_value={"access_token": "a"}) as http:
            W.check_chat("all@x.com")
        self.assertIn("/spaces?pageSize=1", http.call_args_list[-1].args[0])

    def test_status_lists_what_each_sign_in_serves(self):
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            setup_keys.cmd_status(None, lambda: {})
        self.assertIn("Google sign-ins found: work@x.com\n", out.getvalue())
        self.assertIn("Google sign-ins for Gmail: none\n", out.getvalue())
        self.assertIn("Google sign-ins for Sheets and Drive: work@x.com\n", out.getvalue())
        self.assertIn("Google sign-ins for Chat: work@x.com\n", out.getvalue())


def chat(name, sender, text="hi", at="2030-01-01T00:00:00Z", kind="HUMAN", **extra):
    return dict({"name": f"spaces/AAA/messages/{name}", "createTime": at, "text": text,
                 "sender": {"name": sender, "type": kind, "displayName": "Pat"}}, **extra)


class Chat(Base):
    def setUp(self):
        super().setUp()
        self.save(self.plugin, "work@x.com", PLUGIN_SCOPES)
        self.messages, self.urls = [], []
        p = mock.patch.object(S, "http_json", self.http)
        p.start()
        self.addCleanup(p.stop)

    def http(self, url, data=None, headers=None, **kw):
        if url == "https://t":
            return {"access_token": "a", "expires_in": 3600}
        self.urls.append(urllib.parse.unquote(url))
        if url.endswith("/userinfo"):
            return {"sub": "111"}
        if url.endswith("/spaces/AAA"):
            return {"displayName": "Ops"}
        return {"messages": list(self.messages)}

    def start(self, **target):
        src = S.GChat(dict({"space": "spaces/AAA"}, **target))
        src.setup()
        return src

    def test_only_other_people_fire_it(self):
        src = self.start()
        base = src.snapshot()
        self.messages = [chat("m1", "users/111", "mine"), chat("m2", "users/222", "beep", kind="BOT"),
                         chat("m3", "users/333", "answer"), chat("m4", "users/333", "gone", deletionMetadata={})]
        lines = src.changes(base, src.snapshot())
        self.assertEqual(lines, ['New Google Chat message from Pat at 2030-01-01T00:00:00Z: "answer"'])
        self.assertEqual(src.target["account"], "work@x.com")
        self.assertEqual(src.what(), "Google Chat Ops")

    def test_reads_only_what_came_after_the_start_and_one_thread_if_named(self):
        src = self.start(thread="spaces/AAA/threads/T1", since=7200)
        src.snapshot()
        self.assertIn('filter=createTime > "1970-01-01T01:50:00Z" AND thread.name = spaces/AAA/threads/T1',
                      self.urls[-1])
        self.assertIn("orderBy=createTime desc", self.urls[-1])

    def test_an_id_that_would_change_the_address_is_refused(self):
        for bad in ("AAA?x=1", "../users", "", "spaces/AAA/threads/T1", "spaces/../users"):
            with self.assertRaisesRegex(S.SourceError, "space"):
                self.start(space=bad)
        for bad in ('T1" OR x', "spaces/AAA/messages/M1", "spaces/BBB/threads/T1"):
            with self.assertRaisesRegex(S.SourceError, "thread"):
                self.start(thread=bad)

    def test_a_reply_that_does_not_name_you_stops_the_start(self):
        with mock.patch.object(S, "http_json", lambda url, *a, **k: {"access_token": "a"}):
            with self.assertRaisesRegex(S.SourceError, "which Google account"):
                S.GChat({"space": "AAA"}).setup()

    def test_command_line_target(self):
        a = mock.Mock(source="gchat", space="AAA", thread="T1", account=None)
        self.assertEqual(W.build_target(a), {"space": "AAA", "thread": "T1"})
        self.assertIn("gchat", W.DEFAULT_EVERY)


if __name__ == "__main__":
    unittest.main()
