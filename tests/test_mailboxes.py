"""App-password (IMAP) and Apple Mail mailboxes. Run: python3 -m unittest discover -s tests"""
import imaplib
import json
import os
import re
import sys
import tempfile
import time
import unittest

os.environ.setdefault("WATCH_HOME", tempfile.mkdtemp())
os.environ["WATCH_NO_KEYCHAIN"] = "1"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engine"))
import sources as S  # noqa: E402
import mailboxes as M  # noqa: E402

ME = "me@fastmail.com"


def msg(mid, sender, when, refs="", subject="Hi"):
    head = f"Message-ID: <{mid}>\r\nFrom: {sender}\r\nSubject: {subject}\r\n"
    if refs:
        head += f"In-Reply-To: <{refs}>\r\n"
    return {"when": when, "head": (head + "\r\n").encode()}


class FakeImap:
    """Just enough of imaplib for one inbox and one sent folder."""
    folders = {}
    made = []
    capabilities = ("IMAP4REV1",)

    def __init__(self, host, port, ssl_context=None, timeout=None):
        FakeImap.made.append((host, port, ssl_context))

    def login(self, user, password):
        if password != "app-pass":
            raise imaplib.IMAP4.error("AUTHENTICATIONFAILED")

    def list(self):
        return "OK", [b'(\\HasNoChildren) "/" "INBOX"', b'(\\HasNoChildren \\Sent) "/" "Sent Items"']

    def select(self, name, readonly=False):
        assert readonly, "a watch never opens a mailbox for writing"
        self.box = name.strip('"')
        return "OK", [b"1"]

    def uid(self, cmd, *args):
        box = FakeImap.folders.get(self.box, {})
        if cmd == "SEARCH":
            words = " ".join(a for a in args if a)
            hits = []
            for uid, m in box.items():
                head = m["head"].decode().lower()
                ok = True
                for name, value in re.findall(r'HEADER (\S+) "([^"]*)"', words):
                    ok &= any(line.startswith(name.lower() + ":") and value.lower() in line
                              for line in head.split("\r\n"))
                for value in re.findall(r'FROM "([^"]*)"', words):
                    ok &= value.lower() in head
                if ok:
                    hits.append(str(uid))
            return "OK", [" ".join(hits).encode()]
        out = []
        for uid in args[0].split(","):
            m = box[int(uid)]
            stamp = imaplib.Time2Internaldate(m["when"])
            out += [(f'1 (UID {uid} INTERNALDATE {stamp} BODY[HEADER] {{9}}'.encode(), m["head"]), b")"]
        return "OK", out


class Imap(unittest.TestCase):
    def setUp(self):
        t = S.now()
        self.t = t
        FakeImap.made = []
        FakeImap.folders = {
            "INBOX": {1: msg("reply@vendor", "Ann <ann@vendor.com>", t - 10, refs="sent@me"),
                      2: msg("other@vendor", "bob@vendor.com", t - 20)},
            "Sent Items": {1: msg("sent@me", ME, t - 100)},
        }
        self.box = M.ImapMailbox(ME, "imap.fastmail.com", 993, "app-pass", factory=FakeImap)

    def test_thread_holds_the_sent_message_and_the_reply(self):
        tid = self.box.thread_of("sent@me")
        got = {m["message_id"]: m for m in self.box.thread(tid)}
        self.assertEqual(sorted(got), ["<reply@vendor>", "<sent@me>"])
        self.assertIn("SENT", got["<sent@me>"]["labels"])
        self.assertNotIn("SENT", got["<reply@vendor>"]["labels"])
        self.assertTrue(FakeImap.made[0][2].check_hostname, "the server's certificate is checked")

    def test_new_mail_from_a_sender(self):
        got = self.box.from_sender("bob@vendor.com", (self.t - 60) * 1000)
        self.assertEqual([m["message_id"] for m in got], ["<other@vendor>"])
        self.assertEqual(self.box.from_sender("@nobody.com", 0), [])

    def test_reads_the_date_when_the_server_sends_it_last(self):
        class Late(FakeImap):
            def uid(self, cmd, *args):
                typ, data = FakeImap.uid(self, cmd, *args)
                if cmd == "FETCH":
                    for i in range(0, len(data), 2):
                        stamp = data[i][0][data[i][0].index(b"INTERNALDATE"):data[i][0].index(b" BODY")]
                        data[i] = (b"1 (UID 1 BODY[HEADER] {9}", data[i][1])
                        data[i + 1] = b" " + stamp + b")"
                return typ, data
        box = M.ImapMailbox(ME, "imap.fastmail.com", 993, "app-pass", factory=Late)
        got = box.from_sender("bob@vendor.com", (self.t - 60) * 1000)
        self.assertLess(abs(got[0]["internal_ms"] - (self.t - 20) * 1000), 5000)

    def test_refuses_text_that_could_add_commands(self):
        for bad in ('a"b', "a\r\nb", "a\\b"):
            with self.assertRaises(S.SourceError):
                self.box.thread_of(bad)

    def test_a_bad_password_is_a_plain_message(self):
        box = M.ImapMailbox(ME, "imap.fastmail.com", 993, "wrong", factory=FakeImap)
        with self.assertRaisesRegex(S.SourceError, "app password"):
            box.probe()


class OtherServers(unittest.TestCase):
    def setUp(self):
        self.t = S.now()
        FakeImap.folders = {"INBOX": {}, "Sent Messages": {1: msg("sent@me", ME, self.t - 100)}}

    def test_finds_the_sent_folder_when_the_server_does_not_say_which_it_is(self):
        class Unflagged(FakeImap):
            def list(self):
                return "OK", [b'() "/" "INBOX"', (b'() "/" {3}', b"odd"), b'() "/" "Sent Messages"']
        box = M.ImapMailbox(ME, "imap.mail.me.com", 993, "app-pass", factory=Unflagged)
        self.assertEqual(box.thread_of("sent@me"), "<sent@me>")

    def test_an_archived_first_message_does_not_break_a_running_watch(self):
        class Both(FakeImap):
            def list(self):
                return "OK", [b'() "/" "INBOX"', b'(\\Sent) "/" "Sent Messages"']
        box = M.ImapMailbox(ME, "imap.fastmail.com", 993, "app-pass", factory=Both)
        self.assertEqual(box.thread("<gone@x>", since_ms=1), [])
        with self.assertRaises(S.SourceError):
            box.thread("<gone@x>")       # at the start a missing thread is still an error
        apple = M.AppleMail(ME, run=lambda *a, **k: type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})())
        self.assertEqual(apple.thread("<gone@x>", since_ms=1), [])

    def test_a_password_the_server_cannot_take_is_a_plain_message(self):
        class Ascii(FakeImap):
            def login(self, user, password):
                password.encode("ascii")
        with self.assertRaisesRegex(S.SourceError, "app password"):
            M.ImapMailbox(ME, "imap.fastmail.com", 993, "p\u00e4ss", factory=Ascii).probe()


class BadMail(unittest.TestCase):
    def test_a_garbled_header_in_any_message_does_not_stop_the_watch(self):
        for bad in ("=?x-mac-roman?Q?hi?=", "=?utf-8?Q?=FF=FE?=", "=?utf-8?B?a?=", "=?iso-8859-8-i?Q?hello?="):
            m = M.parsed("1", f"Message-ID: <1@x>\r\nFrom: a@b.com\r\nSubject: {bad}\r\nX-Tag: {bad}\r\n", 1000, False)
            self.assertEqual((m["message_id"], m["sender"]), ("<1@x>", "a@b.com"))

    def test_a_dropped_connection_is_opened_again(self):
        class DropsOnce(FakeImap):
            def select(self, name, readonly=False):
                if len(FakeImap.made) == 1:
                    raise imaplib.IMAP4.abort("socket error: EOF")
                return FakeImap.select(self, name, readonly)
        FakeImap.made = []
        box = M.ImapMailbox(ME, "imap.fastmail.com", 993, "app-pass", factory=DropsOnce)
        with self.assertRaises(S.SourceError):
            box.probe()
        box.probe()
        self.assertEqual(len(FakeImap.made), 2)

    def test_apple_mail_probe_checks_for_an_inbox_of_an_enabled_account(self):
        script = M.MAIL_SCRIPT
        self.assertLess(script.index('error "NO_INBOX"'), script.index('if op is "probe"'))
        self.assertEqual(script.count("if enabled of a then"), 2)


class SenderWatch(unittest.TestCase):
    def test_only_that_sender_and_never_the_owner(self):
        t = S.now()
        src = S.Gmail({"account": ME, "from": "@fastmail.com", "after_ms": 0})
        mine = {"id": "1", "sender": ME, "subject": "s", "internal_ms": int(t * 1000), "labels": ["SENT"]}
        lookalike = {"id": "2", "sender": "x@evil.com", "subject": "about @fastmail.com", "internal_ms": int(t * 1000), "labels": []}
        self.assertEqual(src.changes({"messages": []}, {"messages": [mine, lookalike]}), [])


class Registry(unittest.TestCase):
    def test_an_added_inbox_wins_and_a_thread_watch_fires(self):
        t = S.now()
        FakeImap.folders = {"INBOX": {}, "Sent Items": {1: msg("sent@me", ME, t - 100)}}
        with open(S.CONFIG, "w") as f:
            json.dump({"mail_accounts": {ME: {"via": "imap", "host": "imap.fastmail.com"}}}, f)
        S.keychain_get = lambda name: "app-pass" if name == f"mail:{ME}:imap.fastmail.com" else ""
        M.IMAP_FACTORY = FakeImap
        src = S.Gmail({"account": ME, "message": "sent@me"})
        src.setup()
        base = src.snapshot()
        self.assertEqual(src.changes(base, base), [])
        FakeImap.folders["INBOX"][1] = msg("reply@vendor", "ann@vendor.com", t, refs="sent@me")
        again = S.Gmail(src.target)
        self.assertIn("ann@vendor.com", again.changes(base, again.snapshot())[0])
        self.assertIn(ME, S.own_emails())

    def test_sender_watch_fires_only_on_mail_after_the_start(self):
        t = S.now()
        FakeImap.folders = {"INBOX": {1: msg("old@x", "billing@shop.com", t - 500)}, "Sent Items": {}}
        with open(S.CONFIG, "w") as f:
            json.dump({"mail_accounts": {ME: {"via": "imap", "host": "imap.fastmail.com"}}}, f)
        S.keychain_get = lambda name: "app-pass"
        M.IMAP_FACTORY = FakeImap
        src = S.Gmail({"account": ME, "from": "billing@shop.com"})
        src.setup()
        base = src.snapshot()
        self.assertEqual(src.changes(base, base), [])
        FakeImap.folders["INBOX"][2] = msg("new@x", "Billing <billing@shop.com>", t + 5, subject="Invoice")
        again = S.Gmail(src.target)
        self.assertIn("Invoice", again.changes(base, again.snapshot())[0])


class AppleMail(unittest.TestCase):
    def fake(self, out="", code=0, err=""):
        calls = []

        def run(cmd, **kw):
            calls.append(cmd)
            return type("R", (), {"returncode": code, "stdout": out, "stderr": err})()
        return M.AppleMail(ME, run=run), calls

    def test_values_travel_as_arguments_not_script_text(self):
        box, calls = self.fake("id1\x1f5\x1fMessage-ID: <id1>\nFrom: ann@vendor.com\nSubject: Yo\x1e")
        sender = 'x" & (do shell script "id") & "@y.com'
        box.from_sender(sender, 0)
        script = calls[0][calls[0].index("-e") + 1]
        self.assertNotIn(sender, script)
        self.assertIn(sender, calls[0])

    def test_reads_a_message(self):
        sent = int(S.now() - 30 - time.mktime(M.MAIL_EPOCH))
        box, _ = self.fake(f"abc@x\x1f{sent / 1e8}E+8\x1fMessage-ID: <abc@x>\nFrom: Ann <ann@vendor.com>\nSubject: Yo\x1e")
        m = box.message_meta("abc@x")
        self.assertEqual((m["id"], m["message_id"], m["sender"], m["subject"]),
                         ("abc@x", "<abc@x>", "Ann <ann@vendor.com>", "Yo"))
        self.assertLess(abs(m["internal_ms"] - (S.now() - 30) * 1000), 5000)
        time.sleep(1.1)
        self.assertEqual(box.message_meta("abc@x")["internal_ms"], m["internal_ms"], "no drift between checks")

    def test_says_when_mail_is_closed(self):
        box, _ = self.fake(code=1, err="execution error: MAIL_NOT_RUNNING (-2700)")
        with self.assertRaisesRegex(S.SourceError, "Mail is not open"):
            box.probe()


if __name__ == "__main__":
    unittest.main()
