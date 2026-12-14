"""Email without Composio or a Google sign-in: any IMAP server with an app password, or the accounts
already set up in Apple Mail. Both offer what the Email source asks of a mailbox, and only read."""
import email
import email.errors
import email.header
import email.utils
import imaplib
import re
import ssl
import subprocess
import time

import sources as S

IMAP_FACTORY = imaplib.IMAP4_SSL     # tests swap it
MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split()
NEWEST = 300                         # most messages looked at in one folder per check
MAIL_EPOCH = (2020, 1, 1, 0, 0, 0, 0, 0, -1)
HEX_ID = re.compile(r"^[0-9a-f]{16}$")   # a Gmail API message or thread id


def clean(value):
    """Text that goes inside a quoted IMAP string: nothing that could end it or start a command."""
    v = str(value or "").strip()
    if not v or any(ch in v for ch in '"\\\r\n') or not all(32 <= ord(ch) < 127 for ch in v):
        raise S.SourceError("that message id or address has characters an email search cannot take")
    return v


def angled(message_id):
    v = clean(message_id)
    return v if v.startswith("<") else f"<{v}>"


def readable(value):
    """A header as text. Real mail carries unknown character sets and broken encodings: keep those as sent."""
    try:
        text = str(email.header.make_header(email.header.decode_header(value)))
    except (LookupError, ValueError, email.errors.HeaderParseError):
        text = str(value)
    return " ".join(text.split())


def parsed(ident, head, ms, sent):
    """Raw header text -> the same shape the Gmail mailboxes return."""
    h = email.message_from_string(head)
    headers = []
    for name, value in h.items():
        headers.append({"name": name, "value": readable(value)})
    return S.norm_message({"id": ident, "internalDate": ms, "labelIds": ["SENT"] if sent else [],
                           "payload": {"headers": headers}})


def wanted(message, sender):
    """sender is a full address, or "@domain" for anyone there."""
    got = S.addr(message["sender"])
    sender = sender.lower()
    return got.endswith(sender) if sender.startswith("@") else got == sender


class ImapMailbox:
    kind = "app password"

    def __init__(self, email_addr, host, port, password, factory=None):
        if not password:
            raise S.SourceError(f"no app password is saved for {email_addr}; add the inbox again in Watches settings")
        self.email, self.host, self.port, self.password = email_addr.lower(), host, int(port or 993), password
        self.factory = factory or IMAP_FACTORY
        self.conn = None
        self.seen = {}

    def _connect(self):
        if self.conn is None:
            try:
                conn = self.factory(self.host, self.port, ssl_context=ssl.create_default_context(), timeout=30)
                conn.login(self.email, self.password)
            except UnicodeError:
                raise S.SourceError("that app password has characters a mail sign-in cannot take; copy it again")
            except imaplib.IMAP4.error as e:
                raise S.SourceError(f"{self.host} refused the sign-in for {self.email}; "
                                    f"check the app password ({str(e)[:120]})")
            except (OSError, ssl.SSLError) as e:
                raise S.SourceError(f"could not reach {self.host}: {e}")
            self.conn = conn
        return self.conn

    def _call(self, fn, *args):
        try:
            typ, data = fn(*args)
        except (imaplib.IMAP4.error, OSError) as e:
            # A server drops idle connections and sleep breaks them: the next check signs in again.
            if isinstance(e, (imaplib.IMAP4.abort, OSError)):
                self.conn = None
            raise S.SourceError(f"{self.host}: {str(e)[:200]}")
        if typ != "OK":
            raise S.SourceError(f"{self.host} refused a request: {data}")
        return data

    def _gmail(self):
        return "X-GM-EXT-1" in self._connect().capabilities

    def _folders(self):
        """(name, is_sent) for where mail lands and where the owner's mail goes."""
        if not hasattr(self, "_names"):
            listed = self._call(self._connect().list)
            flagged = {}
            named = {}
            for line in listed:
                if not isinstance(line, bytes):     # a name sent as a literal: not one we need
                    continue
                m = re.match(rb'\((?P<flags>[^)]*)\) (?:"[^"]*"|NIL) (?P<name>.+)$', line)
                if m:
                    name = m.group("name").decode(errors="replace").strip().strip('"')
                    named[name.lower()] = name
                    for flag in (b"\\all", b"\\sent"):
                        if flag in m.group("flags").lower().split():
                            flagged[flag] = name
            # Not every server marks its sent folder (iCloud calls it "Sent Messages").
            for usual in ("sent", "sent messages", "sent items"):
                if b"\\sent" not in flagged and usual in named:
                    flagged[b"\\sent"] = named[usual]
            if self._gmail() and b"\\all" in flagged:
                self._names = [(flagged[b"\\all"], False)]
            else:
                self._names = [("INBOX", False)] + ([(flagged[b"\\sent"], True)] if b"\\sent" in flagged else [])
        return self._names

    def _search(self, folder, *criteria):
        conn = self._connect()
        self._call(conn.select, f'"{folder}"', True)
        data = self._call(conn.uid, "SEARCH", None, *criteria)
        return (data[0] or b"").decode().split()[-NEWEST:]

    def _fetch(self, folder, uids, is_sent):
        if not uids:
            return []
        conn = self._connect()
        self._call(conn.select, f'"{folder}"', True)
        data = self._call(conn.uid, "FETCH", ",".join(uids), "(INTERNALDATE BODY.PEEK[HEADER])")
        out = []
        for i, part in enumerate(data):
            if not isinstance(part, tuple):
                continue
            # A server may give the date before or after the header text.
            after = data[i + 1] if i + 1 < len(data) and isinstance(data[i + 1], bytes) else b""
            when = imaplib.Internaldate2tuple(part[0]) or imaplib.Internaldate2tuple(after)
            ms = int(time.mktime(when) * 1000) if when else 0
            m = parsed(None, part[1].decode("utf-8", errors="replace"), ms, is_sent)
            m["id"] = m["message_id"] or f"uid:{folder}:{ms}:{m['sender']}"
            if S.addr(m["sender"]) == self.email and "SENT" not in m["labels"]:
                m["labels"] = ["SENT"]
            self.seen[m["id"]] = m
            out.append(m)
        return out

    def _find(self, *criteria):
        found = {}
        for folder, is_sent in self._folders():
            for m in self._fetch(folder, self._search(folder, *criteria), is_sent):
                found.setdefault(m["id"], m)
        return list(found.values())

    def probe(self):
        self._call(self._connect().select, '"INBOX"', True)

    def thread_of(self, message_id):
        value = clean(message_id)
        if HEX_ID.match(value) and self._gmail():
            hits = self._find("X-GM-MSGID", str(int(value, 16)))
        else:
            hits = self._find("HEADER", "Message-ID", f'"{angled(value)}"')
        if not hits:
            raise S.SourceError(f"{self.email} has no message {value}")
        return hits[0]["message_id"]

    def thread(self, thread_id, since_ms=None):
        value = clean(thread_id)
        if HEX_ID.match(value) and self._gmail():
            found = self._find("X-GM-THRID", str(int(value, 16)))
        else:
            root = f'"{angled(value)}"'
            found = []
            for name in ("Message-ID", "References", "In-Reply-To"):
                found += self._find("HEADER", name, root)
            found = list({m["id"]: m for m in found}.values())
        # Missing is an error when the watch starts. Later the first message may just have been
        # archived; replies are still found by their headers in the inbox.
        if not found and since_ms is None:
            raise S.SourceError(f"{self.email} has no thread {value}")
        return found

    def _since(self, since_ms):
        t = time.gmtime(max(0, (since_ms or 0) / 1000 - 86400))
        return f"{t.tm_mday:02d}-{MONTHS[t.tm_mon - 1]}-{t.tm_year}"

    def _newer(self, messages, since_ms):
        return [m for m in messages if m["internal_ms"] >= (since_ms or 0) - 60_000]

    def recent_ids(self, since_ms, exclude_thread=None):
        folder = self._folders()[0][0]
        got = self._fetch(folder, self._search(folder, "SINCE", self._since(since_ms)), False)
        return [{"id": m["id"], "threadId": ""} for m in self._newer(got, since_ms) if "SENT" not in m["labels"]]

    def message_meta(self, message_id):
        if message_id not in self.seen:
            self._find("HEADER", "Message-ID", f'"{angled(message_id)}"')
        if message_id not in self.seen:
            raise S.SourceError(f"{self.email} no longer has message {message_id}")
        return self.seen[message_id]

    def from_sender(self, sender, since_ms):
        folder = self._folders()[0][0]
        uids = self._search(folder, "SINCE", self._since(since_ms), "FROM", f'"{clean(sender)}"')
        return [m for m in self._newer(self._fetch(folder, uids, False), since_ms) if wanted(m, sender)]


# Every value from outside arrives in argv, never inside the script text.
MAIL_SCRIPT = r'''
on run argv
  if application "Mail" is not running then error "MAIL_NOT_RUNNING"
  set op to item 1 of argv
  set rs to (ASCII character 30)
  set fs to (ASCII character 31)
  set out to ""
  -- Times are sent as seconds since 1 January 2020: the same message must give the same number every check.
  set epoch_ to current date
  set day of epoch_ to 1
  set year of epoch_ to 2020
  set month of epoch_ to January
  set time of epoch_ to 0
  with timeout of 90 seconds
    tell application "Mail"
      if op is "accounts" then
        repeat with a in accounts
          if enabled of a then
            repeat with e in (email addresses of a as list)
              set out to out & (e as text) & linefeed
            end repeat
          end if
        end repeat
        return out
      end if
      set me_ to item 2 of argv
      set acct to missing value
      repeat with a in accounts
        if enabled of a then
          repeat with e in (email addresses of a as list)
            if (e as text) is me_ then set acct to contents of a
          end repeat
        end if
      end repeat
      if acct is missing value then error "NO_ACCOUNT"
      set boxes to {}
      repeat with m in mailboxes of acct
        -- text comparison ignores case: Exchange calls it "Inbox", others "INBOX"
        if (name of m as text) is "inbox" then set boxes to {contents of m}
      end repeat
      if boxes is {} then error "NO_INBOX"
      if op is "probe" then return "ok"
      if op is "one" then
        set wantId to item 3 of argv
        repeat with m in (messages of item 1 of boxes whose message id is wantId)
          return wantId & fs & ((date received of m) - epoch_) & fs & (all headers of m) & rs
        end repeat
        repeat with m in (messages of sent mailbox whose message id is wantId)
          return wantId & fs & ((date received of m) - epoch_) & fs & (all headers of m) & rs
        end repeat
        return ""
      end if
      set cutoff to (current date) - ((item 3 of argv) as integer)
      if op is "from" then
        set found to (messages of item 1 of boxes whose date received > cutoff and sender contains (item 4 of argv))
      else
        set found to (messages of item 1 of boxes whose date received > cutoff)
      end if
      -- newest first, so the limit below never drops the latest mail
      if (count of found) > 1 then
        if (date received of item 1 of found) < (date received of item -1 of found) then set found to reverse of found
      end if
      set n to 0
      repeat with m in found
        set out to out & (message id of m) & fs & ((date received of m) - epoch_) & fs & "Message-ID: <" & (message id of m) & ">" & linefeed & "From: " & (sender of m) & linefeed & "Subject: " & (subject of m) & rs
        set n to n + 1
        if n is greater than or equal to 200 then exit repeat
      end repeat
      return out
    end tell
  end timeout
end run
'''


class AppleMail:
    kind = "Apple Mail"

    def __init__(self, email_addr, run=subprocess.run):
        self.email, self._run = email_addr.lower(), run

    def _script(self, op, *args):
        cmd = ["/usr/bin/osascript", "-e", MAIL_SCRIPT, op] + [str(a) for a in args]
        try:
            r = self._run(cmd, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)
        except subprocess.TimeoutExpired:
            raise S.SourceError("Mail did not answer. If macOS is asking to let Watches control Mail, click Allow")
        except (OSError, subprocess.SubprocessError) as e:
            raise S.SourceError(f"could not ask Mail: {type(e).__name__}")
        if r.returncode != 0:
            err = r.stderr or ""
            if "MAIL_NOT_RUNNING" in err:
                raise S.SourceError("Mail is not open; open it so Watches can read it")
            if "NO_ACCOUNT" in err:
                raise S.SourceError(f"Mail has no account for {self.email}")
            if "NO_INBOX" in err:
                raise S.SourceError(f"Mail shows no inbox for {self.email}")
            if "-1743" in err:
                raise S.SourceError("macOS has not allowed this to control Mail "
                                    "(System Settings > Privacy & Security > Automation)")
            raise S.SourceError(f"Mail answered with an error: {err.strip()[:200]}")
        return r.stdout

    def _messages(self, out):
        got = []
        for record in out.split("\x1e"):
            parts = record.strip("\n").split("\x1f")
            if len(parts) != 3:
                continue
            ident, seconds, head = parts
            ms = int((time.mktime(MAIL_EPOCH) + float(seconds.replace(",", "."))) * 1000)
            m = parsed(ident, head.replace("\r", "\n").replace("\n\n", "\n"), ms, False)
            if S.addr(m["sender"]) == self.email:
                m["labels"] = ["SENT"]
            got.append(m)
        return got

    def accounts(self):
        return sorted({x.strip().lower() for x in self._script("accounts").splitlines() if "@" in x})

    def probe(self):
        self._script("probe", self.email)

    def message_meta(self, message_id):
        value = clean(message_id).strip("<>")
        got = self._messages(self._script("one", self.email, value))
        if not got:
            raise S.SourceError(f"Mail has no message {value} in {self.email}")
        return got[0]

    def thread_of(self, message_id):
        return self.message_meta(message_id)["message_id"]

    def thread(self, thread_id, since_ms=None):
        # Replies are linked to this one by their In-Reply-To and References headers.
        value = clean(thread_id).strip("<>")
        found = self._messages(self._script("one", self.email, value))
        if not found and since_ms is None:     # later it may just have been archived
            raise S.SourceError(f"Mail has no message {value} in {self.email}")
        return found[:1]

    def _age(self, since_ms):
        return int(max(0, S.now() - (since_ms or 0) / 1000)) + 60

    def recent_ids(self, since_ms, exclude_thread=None):
        found = self._messages(self._script("recent", self.email, self._age(since_ms)))
        return [{"id": m["id"], "threadId": ""} for m in found if "SENT" not in m["labels"]]

    def from_sender(self, sender, since_ms):
        found = self._messages(self._script("from", self.email, self._age(since_ms), sender))
        return [m for m in found if wanted(m, sender)]
