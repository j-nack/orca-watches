"""The ten things a watch can wait on (eight tools, any read-only command, and a read-only tool of any
connector that runs on this computer: mcp_source.py). Every source has the same shape:

    src = SOURCES[name](target, opts)
    src.probe()                 raise SourceError if the tool cannot be read
    base = src.snapshot()       a JSON-safe picture of the target now
    changes = src.changes(base, src.snapshot())   [] or a list of plain-text lines

A watch takes one snapshot when it starts and compares every later snapshot to
that one, so a change made while nobody was looking is never lost. `changes`
leaves out the owner's own changes unless opts["include_own"] is set (tests use it),
and anything a bot did unless opts["include_bots"] is set.

Python 3.9, standard library only. API keys come from the environment or macOS Keychain.
Google sign-ins are read from ~/.config/workspace-mcp/credentials/ or ~/.google_workspace_mcp/credentials/.
"""
import email.utils
import hashlib
import http.client
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime

# Saved Google sign-ins, first match wins: the usual folder, then the one the Google Workspace MCP plugin
# uses. WATCH_GOOGLE_CREDS replaces both.
CRED_DIRS = [os.path.expanduser(d) for d in
             ([os.environ["WATCH_GOOGLE_CREDS"]] if os.environ.get("WATCH_GOOGLE_CREDS")
              else ["~/.config/workspace-mcp/credentials", "~/.google_workspace_mcp/credentials"])]
# A sign-in serves a service when it was granted one scope (the last part of its address) from every group.
# Chat also needs to say who signed in, or the owner's own messages could not be left out; "chat-list" can
# name the spaces.
GOOGLE_SCOPES = {"gmail": [{"mail.google.com", "gmail.readonly", "gmail.modify"}],
                 "drive": [{"drive", "drive.readonly"}],
                 "chat": [{"chat.messages", "chat.messages.readonly"},
                          {"openid", "userinfo.email", "userinfo.profile", "email", "profile"}],
                 "chat-list": [{"chat.spaces", "chat.spaces.readonly"}]}
GOOGLE_SERVICE_NAMES = {"gmail": "Gmail", "drive": "Sheets or Drive", "chat": "Google Chat"}


def watch_home():
    if os.environ.get("WATCH_HOME"):
        return os.path.expanduser(os.environ["WATCH_HOME"])
    neutral = os.path.expanduser("~/.watch")
    legacy = os.path.expanduser("~/.claude/watch")
    if os.path.isdir(neutral) or not os.path.isdir(legacy):
        return neutral
    return legacy


CONFIG = os.path.join(watch_home(), "config.json")
COMPOSIO_MCP = "https://connect.composio.dev/mcp"
CLICKUP = "https://api.clickup.com/api/v2"

QUO = "https://api.openphone.com/v1"
MAX_PAGES = 10                     # pages of 100-200 entries read from one thread before giving up out loud
MAX_LINES = 20                     # change lines reported per event; the rest are counted
AUTO_SUBJECT = re.compile(
    r"^\s*(automatic reply|auto[- ]?reply|out of (the )?office|auto:|autoreply|"
    r"delivery status notification|undeliverable|mail delivery (failed|subsystem)|"
    r"\[?\s*(request|ticket|message|inquiry)\s+received\s*\]?\b|"
    r"we('ve| have)\s+received\s+your\s+(request|message|ticket|email|inquiry)|"
    r"thank you for (contacting|reaching out)|"
    r"\[?\s*ticket\s*#?\d+\s*\]?\s*(received|created|opened)\b)",
    re.I,
)

BOUNCE_SENDER = re.compile(r"^(mailer-daemon|postmaster|mail-daemon|microsoftexchange[0-9a-f]*)@", re.I)
BOUNCE_SUBJECT = re.compile(r"^\s*(delivery status notification|undeliverable|undelivered mail|returned mail|"
                            r"failure notice|mail delivery (failed|subsystem))", re.I)


def is_bounce(m):
    """The mail system saying a message was not delivered; "delayed, still trying" is not one."""
    subject = m.get("subject") or ""
    if re.search(r"delay", subject, re.I):
        return False
    # The subject alone is not enough: a person may write about returned mail.
    return bool(BOUNCE_SENDER.match(addr(m["sender"])) or (m.get("auto") and BOUNCE_SUBJECT.match(subject)))


class SourceError(Exception):
    """The tool could not be read. Never treated as 'nothing changed'."""


class NotSetUp(SourceError):
    """This source has no key or sign-in on this computer: a state to report, not a fault."""


class TruncatedReply(SourceError):
    """Composio sent a shortened 'data_preview' instead of the data (large emails)."""


# --------------------------------------------------------------------------- plumbing
def now():
    return time.time()


KEYCHAIN_SERVICE = os.environ.get("WATCH_KEYCHAIN_SERVICE", "orca-watches")
LEGACY_KEYCHAIN_SERVICE = "vaulta-watch"


def keychain_get(name):
    """A key saved in the login Keychain under KEYCHAIN_SERVICE (falls back to legacy vaulta-watch).
    Empty string when missing, locked or anything goes wrong; never prompts (stdin closed) and never waits over 5 s.
    WATCH_SECURITY_BIN swaps the `security` program (tests); WATCH_KEYCHAIN names a keychain file.
    WATCH_NO_KEYCHAIN=1 skips it (tests), unless a fake program is set."""
    if os.environ.get("WATCH_NO_KEYCHAIN") and not os.environ.get("WATCH_SECURITY_BIN"):
        return ""
    services = [KEYCHAIN_SERVICE]
    if LEGACY_KEYCHAIN_SERVICE not in services:
        services.append(LEGACY_KEYCHAIN_SERVICE)
    for svc in services:
        cmd = [os.environ.get("WATCH_SECURITY_BIN") or "/usr/bin/security",
               "find-generic-password", "-s", svc, "-a", name, "-w"]
        if os.environ.get("WATCH_KEYCHAIN"):
            cmd.append(os.environ["WATCH_KEYCHAIN"])
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=5, stdin=subprocess.DEVNULL)
        except (OSError, subprocess.SubprocessError, ValueError):
            return ""
        val = out.stdout.strip() if out.returncode == 0 else ""
        if val:
            return val
    return ""


def read_env_value(name):
    """A key from the environment, else from this plugin's own Keychain items. Nowhere else."""
    return os.environ.get(name) or keychain_get(name)


# A tool whose name has any of these may change something: never called by a watch, never allowed in
# a pickup. One list, shared by watch.py and mcp_source.py.
WRITE_WORDS = ("create", "update", "send", "delete", "post", "modify", "manage", "trash", "write", "draft",
               "move", "share", "add_", "mark", "label", "archive", "reply", "forward", "react", "upload",
               "attach", "merge", "submit", "complete")


def alert_bot_token():
    """The person's Slack app token (chat:write, chat:write.customize, groups:history). Never another app's token."""
    return read_env_value("ALERT_BOT_TOKEN")


def _curl(url, body, headers, timeout):
    """Fallback for hosts this computer's Python (LibreSSL 2.8) cannot reach, such as Quo's
    API (Quo GOTCHAS: TLSV1_ALERT_PROTOCOL_VERSION). Secrets go in on stdin, never argv."""
    import tempfile
    cfg = [f'url = "{url}"', "silent", "show-error", f"max-time = {timeout}", 'write-out = "\\n%{http_code}"']
    cfg += [f'header = "{k}: {v}"' for k, v in headers.items()]
    tmp = None
    try:
        if body is not None:
            fd, tmp = tempfile.mkstemp(prefix="watch-body-")      # 0600, removed below
            with os.fdopen(fd, "wb") as f:
                f.write(body)
            cfg.append(f'data-binary = "@{tmp}"')
        r = subprocess.run(["curl", "--config", "-"], input=("\n".join(cfg) + "\n").encode(),
                           capture_output=True, timeout=timeout + 10)
    finally:
        if tmp:
            os.remove(tmp)
    if r.returncode != 0:
        raise SourceError(f"curl could not reach {urllib.parse.urlparse(url).netloc}: {r.stderr.decode(errors='replace')[:200]}")
    text, _, code = r.stdout.decode(errors="replace").rpartition("\n")
    if not code.startswith("2"):
        raise SourceError(f"HTTP {code} from {urllib.parse.urlparse(url).netloc}: {text[:300]}")
    try:
        return json.loads(text or "{}")
    except ValueError:
        raise SourceError(f"{urllib.parse.urlparse(url).netloc} sent something that is not JSON: {text[:200]}")


def http_json(url, data=None, headers=None, timeout=30, method=None):
    """GET or POST JSON. Any failure raises SourceError. Falls back to curl on TLS errors."""
    host = urllib.parse.urlparse(url).netloc
    headers = dict(headers or {})
    body = None
    if data is not None:
        body = data if isinstance(data, bytes) else json.dumps(data).encode()
    req = urllib.request.Request(url, body, headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read()
            return json.loads(raw or b"{}")
    except urllib.error.HTTPError as e:
        raise SourceError(f"HTTP {e.code} from {host}: {e.read().decode(errors='replace')[:300]}")
    except urllib.error.URLError as e:
        if "SSL" in str(e.reason) or "TLS" in str(e.reason):
            return _curl(url, body, headers, timeout)
        raise SourceError(f"network error reaching {host}: {e.reason!r}")
    except (http.client.HTTPException, OSError, ValueError) as e:
        raise SourceError(f"network error reaching {host}: {e!r}")


def clip(text, n=300):
    text = " ".join(str(text or "").split())
    return text if len(text) <= n else text[: n - 1] + "…"


def to_ms(value):
    """ms epoch from an int/str of ms, or an ISO 8601 string."""
    if value in (None, ""):
        return 0
    try:
        return int(value)
    except (TypeError, ValueError):
        pass
    try:
        return int(datetime.fromisoformat(str(value).replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return 0


def capped(lines):
    if len(lines) <= MAX_LINES:
        return lines
    return lines[:MAX_LINES] + [f"... and {len(lines) - MAX_LINES} more changes"]


def local_config():
    try:
        with open(CONFIG) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def own_emails():
    """Every mailbox of the owner's: config.json "own_emails", plus each saved Google login."""
    mine = {a.lower() for a in local_config().get("own_emails", [])} | {a.lower() for a in mail_accounts()}
    return mine | set(google_logins())


def _covers(path, service):
    try:
        with open(path) as f:
            scopes = json.load(f).get("scopes")
    except (OSError, ValueError, AttributeError):
        return True              # unreadable: GoogleLogin says why
    if not scopes:
        return not service.startswith("chat")     # an older file with no list: tried as before, never for Chat
    if isinstance(scopes, str):
        scopes = scopes.split()
    granted = {x.rstrip("/").rsplit("/", 1)[-1] for x in scopes}
    return all(granted & group for group in GOOGLE_SCOPES[service])


def google_logins(service=None):
    """{email: file} of the saved Google sign-ins that can serve `service` (None: any of them)."""
    found = {}
    for folder in CRED_DIRS:
        try:
            names = sorted(os.listdir(folder))
        except OSError:
            continue
        for n in names:
            email_addr, path = n[:-5].lower(), os.path.join(folder, n)
            if n.endswith(".json") and "@" in n and email_addr not in found and (not service or _covers(path, service)):
                found[email_addr] = path
    return found


def default_google(service=None):
    """The Google login a watch uses when none is named: the configured default, else the only one there is."""
    acct = local_config().get("default_google", "")
    logins = google_logins(service)
    # A default whose sign-in is gone must not stand in the way of the only one left. (An inbox needs no Google sign-in.)
    if acct and (service == "gmail" or len(logins) != 1 or acct.lower() in google_logins()):
        return acct
    if len(logins) == 1:
        return next(iter(logins))
    if not logins:
        raise NotSetUp("no Google sign-in for this is saved on this computer")
    raise SourceError(f"no default_google in {CONFIG}; add the Google login to use when a watch names none")


def cubby_base():
    base = os.environ.get("WATCH_CUBBY_API") or local_config().get("cubby_api_base", "")
    if not base:
        raise SourceError(f"no cubby_api_base in {CONFIG}; add Cubby's API address provided by Cubby")
    return base.rstrip("/")


class Source:
    name = "?"
    started = 0          # when the watch was created, if it is one

    def __init__(self, target, opts=None):
        self.target, self.opts = dict(target), dict(opts or {})

    def setup(self):
        """Fill in derived target fields at start (thread id, start time). Returns the target."""
        return self.target

    def probe(self):
        self.snapshot()

    def what(self):
        return self.name


# --------------------------------------------------------------------------- Google
class GoogleLogin:
    """A saved Google OAuth login on this computer, used read-only."""
    _cache = {}

    def __init__(self, email_addr, service=None):
        self.email = email_addr.lower()
        self.path = google_logins(service).get(self.email)
        if not self.path:
            if service and self.email in google_logins():
                raise SourceError(f"the saved Google login for {self.email} does not include "
                                  f"{GOOGLE_SERVICE_NAMES[service]} access; sign in again and allow it")
            raise NotSetUp(f"cannot read the saved Google login for {self.email}: none is saved on this computer")
        try:
            with open(self.path) as f:
                self.cred = json.load(f)
        except (OSError, ValueError) as e:
            raise SourceError(f"cannot read the saved Google login for {self.email}: {e}")
        if not self.cred.get("refresh_token"):
            raise SourceError(f"the saved Google login for {self.email} has no refresh token; sign in again")

    def token(self):
        tok, exp = GoogleLogin._cache.get(self.path, (None, 0))
        if tok and now() < exp - 60:
            return tok
        c = self.cred
        r = http_json(c["token_uri"], urllib.parse.urlencode({
            "client_id": c["client_id"], "client_secret": c["client_secret"],
            "refresh_token": c["refresh_token"], "grant_type": "refresh_token"}).encode())
        GoogleLogin._cache[self.path] = (r["access_token"], now() + int(r.get("expires_in", 3000)))
        return r["access_token"]

    def get(self, url):
        return http_json(url, headers={"Authorization": "Bearer " + self.token()})


def has_google_login(email_addr, service="gmail"):
    return email_addr.lower() in google_logins(service)


# ---- Gmail (ported from reply-watch; same rules for what counts as a reply)
META = "&".join("metadataHeaders=" + h for h in
                ("From", "Subject", "Auto-Submitted", "X-Autoreply", "X-Autorespond", "Precedence",
                 "Message-ID", "In-Reply-To", "References"))
MSG_ID_RE = re.compile(r"<[^<>\s]+>")
GMAIL_CACHE_MAX = 1000


def parse_msg_ids(value):
    if not value:
        return []
    ids = [m.lower() for m in MSG_ID_RE.findall(str(value))]
    if not ids and str(value).strip():
        tok = str(value).strip().lower()
        ids = [tok if tok.startswith("<") else f"<{tok}>"]
    return ids


def norm_message(m):
    headers = {}
    for h in (m.get("payload") or {}).get("headers", []) or []:
        headers[h.get("name", "").lower()] = h.get("value", "")
    # RFC 3834: auto-replied = OOO/vacation/bounce; auto-generated = helpdesk/ticketing systems
    # (Zendesk, Freshdesk, Jira, Intercom) which stamp it on real human agent replies too.
    auto_sub = headers.get("auto-submitted", "").strip().lower()
    msg_ids = parse_msg_ids(headers.get("message-id", ""))
    refs = []
    for key in ("in-reply-to", "references"):
        for mid in parse_msg_ids(headers.get(key, "")):
            if mid not in refs:
                refs.append(mid)
    return {"id": m.get("id") or m.get("messageId"),
            "internal_ms": to_ms(m.get("internalDate") or m.get("messageTimestamp")),
            "labels": m.get("labelIds") or [],
            "sender": m.get("sender") or m.get("from") or headers.get("from", ""),
            "subject": m.get("subject") or headers.get("subject", ""),
            "message_id": msg_ids[0] if msg_ids else "",
            "refs": refs,
            "auto": bool(auto_sub.startswith("auto-replied")
                         or "x-autoreply" in headers or "x-autorespond" in headers
                         or headers.get("precedence", "").lower() in ("auto_reply", "bulk", "junk"))}


def _gmail_cache_path():
    return os.path.join(watch_home(), "gmail-meta-cache.json")


def _load_gmail_cache():
    try:
        with open(_gmail_cache_path()) as f:
            d = json.load(f)
            return d if isinstance(d, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_gmail_cache(cache):
    path = _gmail_cache_path()
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        for acct, entries in list(cache.items()):
            if isinstance(entries, dict) and len(entries) > GMAIL_CACHE_MAX:
                keep = sorted(entries.items(), key=lambda kv: (kv[1].get("internal_ms") or 0))[-GMAIL_CACHE_MAX:]
                cache[acct] = dict(keep)
        tmp = f"{path}.{os.getpid()}.tmp"
        with open(tmp, "w") as f:
            json.dump(cache, f)
        os.replace(tmp, path)
    except OSError:
        pass


def addr(text):
    return email.utils.parseaddr(text or "")[1].lower()


class GmailDirect:
    kind = "saved login on this computer"

    def __init__(self, email_addr):
        self.login = GoogleLogin(email_addr, "gmail")

    def _get(self, path):
        return self.login.get("https://gmail.googleapis.com/gmail/v1/users/me/" + path)

    def probe(self):
        self._get("profile")

    def thread_of(self, message_id):
        return self._get(f"messages/{message_id}?format=minimal")["threadId"]

    def thread(self, thread_id, since_ms=None):
        d = self._get(f"threads/{thread_id}?format=metadata&{META}")
        return [norm_message(m) for m in d.get("messages", [])]

    def recent_ids(self, since_ms, exclude_thread=None):
        after_s = max(0, int((since_ms or 0) / 1000) - 60)
        q = urllib.parse.quote(f"in:anywhere after:{after_s} -from:me -in:drafts")
        out, token = [], ""
        for _ in range(5):
            path = f"messages?q={q}&maxResults=500" + (f"&pageToken={token}" if token else "")
            d = self._get(path)
            for m in d.get("messages") or []:
                if m.get("id") and m.get("threadId") != exclude_thread:
                    out.append({"id": m["id"], "threadId": m.get("threadId", "")})
            token = d.get("nextPageToken") or ""
            if not token:
                break
        return out

    def message_meta(self, message_id):
        return norm_message(self._get(f"messages/{message_id}?format=metadata&{META}"))

    def from_sender(self, sender, since_ms):
        q = urllib.parse.quote(f"from:{sender} after:{max(0, int((since_ms or 0) / 1000) - 60)}")
        d = self._get(f"messages?q={q}&maxResults=50")
        return [self.message_meta(m["id"]) for m in d.get("messages") or []]


def unwrap_mcp(raw):
    """Composio's MCP reply: an event stream whose result.content[0].text is JSON."""
    frames = []
    for line in raw.splitlines():
        if line.startswith("data:"):
            try:
                frames.append(json.loads(line[5:].strip()))
            except ValueError:
                pass
    if not frames and raw.strip().startswith("{"):
        frames.append(json.loads(raw))
    frame = next((f for f in frames if f.get("id") == 1), None)
    if not frame:
        raise SourceError(f"Composio sent no reply frame: {raw[:200]!r}")
    if frame.get("error"):
        raise SourceError(f"Composio refused the call: {str(frame['error'])[:300]}")
    content = (frame.get("result") or {}).get("content") or [{}]
    try:
        d = json.loads(content[0].get("text") or "{}")
    except ValueError:
        raise SourceError(f"Composio reply was not JSON: {str(content)[:200]}")
    if (frame.get("result") or {}).get("isError") and not (d.get("data") or {}).get("results"):
        raise SourceError(f"Composio reported an error: {str(d.get('error'))[:300]}")
    return d


class ComposioGmail:
    """A shared business inbox read through Composio Connect with COMPOSIO_CONSUMER_KEY
    (company rules allow Composio for Gmail). That workspace's accounts are not the
    claude.ai connector's: ids are looked up by email at runtime."""
    kind = "Composio"
    _accounts = None

    def __init__(self, email_addr):
        self.email = email_addr
        self.key = read_env_value("COMPOSIO_CONSUMER_KEY")
        if not self.key:
            raise SourceError(f"{email_addr} is read through Composio, and the Composio key is not saved on this computer (run watch setup)")
        accts = self._account_ids()
        if email_addr not in accts:
            raise SourceError(f"{email_addr} is not connected in the Composio workspace this key opens "
                              f"(it has: {', '.join(sorted(accts)) or 'none'}). Run: watch setup inboxes, to see every inbox this key opens")
        self.account_id = accts[email_addr]

    def _mcp(self, name, arguments):
        body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": arguments}}
        req = urllib.request.Request(COMPOSIO_MCP, json.dumps(body).encode(), {
            "Content-Type": "application/json", "Accept": "application/json, text/event-stream",
            "x-consumer-api-key": self.key})
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                raw = r.read().decode(errors="replace")
        except urllib.error.HTTPError as e:
            raise SourceError(f"HTTP {e.code} from Composio: {e.read().decode(errors='replace')[:300]}")
        except (urllib.error.URLError, http.client.HTTPException, OSError) as e:
            raise SourceError(f"network error reaching Composio: {e!r}")
        return unwrap_mcp(raw)

    def _account_ids(self):
        if ComposioGmail._accounts is None:
            d = self._mcp("COMPOSIO_MANAGE_CONNECTIONS", {"toolkits": [{"name": "gmail", "action": "list"}]})
            accts = (((d.get("data") or {}).get("results") or {}).get("gmail") or {}).get("accounts") or []
            ComposioGmail._accounts = {(a.get("user_info") or {}).get("email", "").lower(): a["id"]
                                       for a in accts if a.get("status") == "active"}
        return ComposioGmail._accounts

    def _run(self, slug, arguments):
        d = self._mcp("COMPOSIO_MULTI_EXECUTE_TOOL", {
            "tools": [{"tool_slug": slug, "account": self.account_id, "arguments": arguments}],
            "sync_response_to_workbench": False})
        results = (d.get("data") or {}).get("results") or []
        if not results:
            raise SourceError(f"Composio {slug} returned no result for {self.email}: {str(d.get('error'))[:300]}")
        r = results[0]
        if r.get("error"):
            raise SourceError(f"Composio {slug} failed for {self.email}: {str(r['error'])[:300]}")
        resp = r.get("response") or {}
        if not isinstance(resp, dict) or "data" not in resp:
            raise TruncatedReply(f"Composio {slug} sent a shortened preview for {self.email}")
        return resp["data"] or {}

    def probe(self):
        self._run("GMAIL_GET_PROFILE", {})

    def thread_of(self, message_id):
        d = self._run("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", {"message_id": message_id, "format": "minimal"})
        if not d.get("threadId"):
            raise SourceError(f"Composio returned no thread for message {message_id}")
        return d["threadId"]

    def thread(self, thread_id, since_ms=None):
        try:
            msgs, token = [], None
            for _ in range(20):
                args = {"thread_id": thread_id}
                if token:
                    args["page_token"] = token
                d = self._run("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", args)
                msgs += d.get("messages") or []
                token = d.get("nextPageToken")
                if not token:
                    break
            if not msgs:
                raise SourceError(f"Composio returned an empty thread {thread_id} for {self.email}")
            return [norm_message(m) for m in msgs]
        except TruncatedReply:
            return self._thread_by_ids(thread_id, since_ms)

    def _thread_by_ids(self, thread_id, since_ms):
        since_s = int((since_ms or (now() - 30 * 86400) * 1000) / 1000) - 86400
        ids, token = [], None
        for _ in range(10):
            args = {"query": f"in:anywhere after:{since_s}", "max_results": 100, "ids_only": True}
            if token:
                args["page_token"] = token
            d = self._run("GMAIL_FETCH_EMAILS", args)
            ids += [m["messageId"] for m in d.get("messages") or [] if m.get("threadId") == thread_id]
            token = d.get("nextPageToken")
            if not token:
                break
        else:
            raise SourceError(f"{self.email}: more than 1,000 messages since the watch started")
        return [norm_message(self._run("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", {"message_id": i, "format": "metadata"}))
                for i in ids]

    def recent_ids(self, since_ms, exclude_thread=None):
        after_s = max(0, int((since_ms or 0) / 1000) - 60)
        out, token = [], None
        for _ in range(5):
            args = {"query": f"in:anywhere after:{after_s} -from:me -in:drafts",
                    "max_results": 100, "ids_only": True}
            if token:
                args["page_token"] = token
            d = self._run("GMAIL_FETCH_EMAILS", args)
            for m in d.get("messages") or []:
                mid = m.get("messageId") or m.get("id")
                if mid and m.get("threadId") != exclude_thread:
                    out.append({"id": mid, "threadId": m.get("threadId", "")})
            token = d.get("nextPageToken")
            if not token:
                break
        return out

    def message_meta(self, message_id):
        return norm_message(self._run("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
                                      {"message_id": message_id, "format": "metadata"}))

    def from_sender(self, sender, since_ms):
        query = f"from:{sender} after:{max(0, int((since_ms or 0) / 1000) - 60)}"
        d = self._run("GMAIL_FETCH_EMAILS", {"query": query, "max_results": 50, "ids_only": True})
        return [self.message_meta(m.get("messageId") or m.get("id")) for m in d.get("messages") or []]


def mail_accounts():
    """Inboxes added in Watches settings: config.json "mail_accounts", address -> {via, host, port}."""
    found = local_config().get("mail_accounts")
    return found if isinstance(found, dict) else {}


def mailbox(email_addr):
    email_addr = email_addr.strip().lower()
    added = mail_accounts().get(email_addr)
    if isinstance(added, dict):
        import mailboxes
        if added.get("via") == "apple-mail":
            return mailboxes.AppleMail(email_addr)
        return mailboxes.ImapMailbox(email_addr, added.get("host", ""), added.get("port", 993),
                                     keychain_get(f"mail:{email_addr}:{added.get('host', '')}"))
    return GmailDirect(email_addr) if has_google_login(email_addr) else ComposioGmail(email_addr)


class Gmail(Source):
    """target: account, thread (or message to find it); after_ms and start_id are set at start."""
    name = "gmail"

    def box(self):
        if not hasattr(self, "_box"):
            self._box = mailbox(self.target["account"])
        return self._box

    def setup(self):
        t, box = self.target, self.box()
        t["account"] = t["account"].lower()
        if t.get("from"):      # any new mail from one person or domain
            t["from"] = t["from"].strip().lower()
            if not SENDER_RE.match(t["from"]):
                raise SourceError("--from takes an address (ann@vendor.com) or a domain (@vendor.com)")
            box.probe()
            t.setdefault("after_ms", int(now() * 1000))
            return t
        if not t.get("thread"):
            t["thread"] = box.thread_of(t["message"])
        msgs = box.thread(t["thread"])
        if "after_ms" not in t:
            sent = [m for m in msgs if m["id"] == t.get("message")]
            if not sent:      # start from the owner's newest message, so a reply already there still counts
                sent = sorted((m for m in msgs if "SENT" in m["labels"]), key=lambda m: m["internal_ms"])[-1:]
            t["after_ms"] = sent[0]["internal_ms"] if sent else max((m["internal_ms"] for m in msgs), default=0)
            t["start_id"] = sent[0]["id"] if sent else None
        t.setdefault("subject", msgs[-1]["subject"] if msgs else "")
        mids = sorted({m["message_id"] for m in msgs if m.get("message_id")})
        if mids:
            t["message_ids"] = mids
        return t

    def probe(self):
        self.box().probe()

    def what(self):
        if self.target.get("from"):
            return f"new email from {self.target['from']} in {self.target['account']}"
        return f"email thread {self.target.get('thread')} in {self.target['account']}"

    def snapshot(self):
        box = self.box()
        if self.target.get("from"):
            return {"messages": box.from_sender(self.target["from"], self.target.get("after_ms"))}
        tid = self.target["thread"]
        after_ms = self.target.get("after_ms")
        msgs = box.thread(tid, since_ms=after_ms)
        known_ids = {m["message_id"] for m in msgs if m.get("message_id")}
        known_ids.update(self.target.get("message_ids") or [])
        if known_ids and hasattr(box, "recent_ids") and hasattr(box, "message_meta"):
            seen_in_thread = {m["id"] for m in msgs}
            cands = [c for c in box.recent_ids(after_ms, exclude_thread=tid)
                     if c.get("id") and c["id"] not in seen_in_thread]
            if cands:
                acct = self.target["account"].lower()
                cache = _load_gmail_cache()
                acct_cache = cache.setdefault(acct, {})
                dirty = False
                fetched = []
                for c in cands:
                    cid = c["id"]
                    meta = acct_cache.get(cid)
                    if meta is None or "refs" not in meta:
                        meta = box.message_meta(cid)
                        acct_cache[cid] = meta
                        dirty = True
                    fetched.append(meta)
                if dirty:
                    _save_gmail_cache(cache)
                # Transitive In-Reply-To / References link: e.g. sent A -> auto-ack B -> human reply C
                remaining = fetched
                changed = True
                while changed and remaining:
                    changed = False
                    next_rem = []
                    for m in remaining:
                        if any(r in known_ids for r in (m.get("refs") or [])):
                            msgs.append(m)
                            if m.get("message_id"):
                                known_ids.add(m["message_id"])
                            changed = True
                        else:
                            next_rem.append(m)
                    remaining = next_rem
        return {"messages": msgs}

    def changes(self, base, new):
        if self.target.get("from"):
            old = {m["id"] for m in base.get("messages", [])}
            who = self.target["from"]
            mine = set() if self.opts.get("include_own") else (own_emails() | {self.target["account"]})
            # A mail service's own "from" search is loose: check the address here.
            hits = [m for m in new["messages"]
                    if m["internal_ms"] > self.target.get("after_ms", 0) and m["id"] not in old
                    and (addr(m["sender"]).endswith(who) if who.startswith("@") else addr(m["sender"]) == who)
                    and addr(m["sender"]) not in mine and "DRAFT" not in m["labels"]]
            if not hits:
                return []
            m = max(hits, key=lambda m: m["internal_ms"])
            return [f"New email from {m['sender']}: \"{m.get('subject', '')}\" (message id {m['id']}). "
                    "Read it with your email tools."]
        mine = set() if self.opts.get("include_own") else (own_emails() | {self.target["account"]})
        hits = [m for m in new["messages"]
                if m["internal_ms"] > self.target.get("after_ms", 0) and m["id"] != self.target.get("start_id")
                and "DRAFT" not in m["labels"] and ("SENT" not in m["labels"] or self.opts.get("include_own"))
                and addr(m["sender"]) not in mine and addr(m["sender"]) != ""]
        bounces = [m for m in hits if is_bounce(m)]
        hits = [m for m in hits if m not in bounces
                and not m.get("auto") and not AUTO_SUBJECT.match(m.get("subject") or "")]
        if not hits and bounces:
            m = max(bounces, key=lambda m: m["internal_ms"])
            return [f"Your email was not delivered: \"{m.get('subject', '')}\". Check the address and send it again."]
        if not hits:
            return []
        m = max(hits, key=lambda m: m["internal_ms"])
        return [f"New reply from {m['sender']}: \"{m.get('subject', '')}\" (message id {m['id']}). "
                "Read it with your email tools."]


SENDER_RE = re.compile(r"^[a-z0-9._%+-]*@[a-z0-9.-]+\.[a-z]{2,}$")


# ---- Drive and Sheets
DRIVE = "https://www.googleapis.com/drive/v3/files"


class Drive(Source):
    """target: folder (new files in it) or file (the file changed); account (default: config.json default_google)."""
    name = "drive"

    def login(self):
        return GoogleLogin(self.target.get("account") or default_google("drive"), "drive")

    def what(self):
        return f"Drive {'folder' if self.target.get('folder') else 'file'} {self.target.get('folder') or self.target.get('file')}"

    def snapshot(self):
        lg, t = self.login(), self.target
        if t.get("folder"):
            q = urllib.parse.quote(f"'{t['folder']}' in parents and trashed=false")
            files, token = [], ""
            for _ in range(10):
                d = lg.get(f"{DRIVE}?q={q}&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true"
                           f"&fields=nextPageToken,files(id,name,createdTime,lastModifyingUser(emailAddress,displayName))"
                           + (f"&pageToken={token}" if token else ""))
                files += d.get("files", [])
                token = d.get("nextPageToken")
                if not token:
                    break
            return {"files": {f["id"]: {"name": f.get("name"), "by": (f.get("lastModifyingUser") or {}).get("emailAddress", ""),
                                        "by_name": (f.get("lastModifyingUser") or {}).get("displayName", "")} for f in files}}
        d = lg.get(f"{DRIVE}/{t['file']}?supportsAllDrives=true&fields=id,name,modifiedTime,version,trashed,"
                   "lastModifyingUser(emailAddress,displayName)")
        return {"name": d.get("name"), "modified": d.get("modifiedTime"), "version": d.get("version"),
                "trashed": d.get("trashed", False), "by": (d.get("lastModifyingUser") or {}).get("emailAddress", ""),
                "by_name": (d.get("lastModifyingUser") or {}).get("displayName", "")}

    def _own(self, who):
        return (not self.opts.get("include_own")) and who.lower() in own_emails()

    def changes(self, base, new):
        if self.target.get("folder"):
            added = [(i, f) for i, f in new["files"].items() if i not in base["files"] and not self._own(f["by"])]
            return capped([f"New file \"{f['name']}\" (id {i}) added by {f['by_name'] or f['by'] or 'someone'}"
                           for i, f in added])
        if new["version"] == base["version"] and new["trashed"] == base["trashed"]:
            return []
        if self._own(new["by"]):
            return []
        what = "moved to the trash" if new["trashed"] and not base["trashed"] else "changed"
        return [f"\"{new['name']}\" was {what} by {new['by_name'] or new['by'] or 'someone'} at {new['modified']}"]


def a1(col, row):
    s, n = "", col + 1
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return f"{s}{row + 1}"


class Sheets(Source):
    """target: spreadsheet id, optional range (A1, e.g. "Leads!A1:H200"); default every tab.
    Cells are compared as formulas, so a recalculation (NOW(), imports) is not a change;
    Drive's modified time gates the cell read."""
    name = "sheets"

    def login(self):
        return GoogleLogin(self.target.get("account") or default_google("drive"), "drive")

    def what(self):
        return f"Google Sheet {self.target['spreadsheet']}" + (f" range {self.target['range']}" if self.target.get("range") else "")

    def _meta(self):
        return self.login().get(f"{DRIVE}/{self.target['spreadsheet']}?supportsAllDrives=true"
                                "&fields=name,modifiedTime,version,lastModifyingUser(emailAddress,displayName)")

    def _cells(self):
        lg, sid = self.login(), self.target["spreadsheet"]
        if self.target.get("range"):
            ranges = [self.target["range"]]
        else:
            d = lg.get(f"https://sheets.googleapis.com/v4/spreadsheets/{sid}?fields=sheets.properties.title")
            ranges = [s["properties"]["title"] for s in d.get("sheets", [])][:10]
        q = "&".join("ranges=" + urllib.parse.quote(r) for r in ranges)
        d = lg.get(f"https://sheets.googleapis.com/v4/spreadsheets/{sid}/values:batchGet?{q}"
                   "&valueRenderOption=FORMULA&majorDimension=ROWS")
        out = {}
        for vr in d.get("valueRanges", []):
            tab = vr.get("range", "").split("!")[0].strip("'")
            for r, row in enumerate(vr.get("values", [])[:5000]):
                for c, v in enumerate(row):
                    if v not in ("", None):
                        out[f"{tab}!{a1(c, r)}"] = str(v)[:200]
        if len(out) > 60000:
            raise SourceError(f"{self.what()} has {len(out)} filled cells; give the watch a smaller range")
        return out

    def snapshot(self):
        m = self._meta()
        snap = {"name": m.get("name"), "modified": m.get("modifiedTime"), "version": m.get("version"),
                "by": (m.get("lastModifyingUser") or {}).get("emailAddress", ""),
                "by_name": (m.get("lastModifyingUser") or {}).get("displayName", "")}
        cache = getattr(self, "_last", None)
        if cache and cache["version"] == snap["version"]:
            snap["cells"] = cache["cells"]
        else:
            snap["cells"] = self._cells()
        self._last = snap
        return snap

    def changes(self, base, new):
        if new["version"] == base["version"]:
            return []
        if not self.opts.get("include_own") and new["by"].lower() in own_emails():
            return []
        diffs = []
        for k in sorted(set(base["cells"]) | set(new["cells"])):
            a, b = base["cells"].get(k, ""), new["cells"].get(k, "")
            if a != b:
                diffs.append(f"{k}: \"{clip(a, 80)}\" -> \"{clip(b, 80)}\"")
        if not diffs:
            return []        # formatting, comments or a tab outside the range
        who = new["by_name"] or new["by"] or "someone"
        return capped([f"\"{new['name']}\" edited by {who} (cells since the watch started):"] + diffs)


# --------------------------------------------------------------------------- ClickUp
class ClickUp(Source):
    """target: task id. opts: rule any|status|comment (default any), to (status name)."""
    name = "clickup"
    _me = None

    def h(self):
        tok = read_env_value("CLICKUP_API_TOKEN")
        if not tok:
            raise NotSetUp("the ClickUp key is not saved on this computer (add it under Settings > Sources)")
        return {"Authorization": tok}

    def me(self):
        if ClickUp._me is None:
            ClickUp._me = str(http_json(f"{CLICKUP}/user", headers=self.h())["user"]["id"])
        return ClickUp._me

    def what(self):
        return f"ClickUp task {self.target['task']}"

    def snapshot(self):
        tid = self.target["task"]
        t = http_json(f"{CLICKUP}/task/{tid}", headers=self.h())
        c = http_json(f"{CLICKUP}/task/{tid}/comment", headers=self.h()).get("comments", [])
        return {"name": t.get("name"), "url": t.get("url"), "status": (t.get("status") or {}).get("status"),
                "assignees": sorted(a.get("username") or str(a.get("id")) for a in t.get("assignees") or []),
                "due": t.get("due_date"), "updated": t.get("date_updated"), "archived": t.get("archived", False),
                "description": hashlib.sha1((t.get("text_content") or "").encode()).hexdigest()[:12],
                "comments": [{"id": str(x.get("id")), "by": str((x.get("user") or {}).get("id")),
                              "by_name": (x.get("user") or {}).get("username", ""), "text": clip(x.get("comment_text"), 500)}
                             for x in c]}

    def changes(self, base, new):
        rule, out = self.opts.get("rule", "any"), []
        own = None if self.opts.get("include_own") else self.me()
        old_ids = {c["id"] for c in base["comments"]}
        for c in new["comments"]:
            if c["id"] not in old_ids and c["by"] != own and rule in ("any", "comment"):
                out.append(f"New comment by {c['by_name']}: \"{c['text']}\"")
        if new["status"] != base["status"] and rule in ("any", "status"):
            want = (self.opts.get("to") or "").lower()
            if not want or new["status"].lower() == want:
                out.append(f"Status changed from \"{base['status']}\" to \"{new['status']}\"")
        if rule == "any":
            if new["assignees"] != base["assignees"]:
                out.append(f"Assignees changed from {base['assignees'] or 'nobody'} to {new['assignees'] or 'nobody'}")
            if new["due"] != base["due"]:
                out.append("Due date changed")
            if new["name"] != base["name"]:
                out.append(f"Renamed to \"{new['name']}\"")
            if new["description"] != base["description"]:
                out.append("Description edited")
            if new["archived"] and not base["archived"]:
                out.append("Task archived")
        if out:
            out.insert(0, f"Task \"{new['name']}\" ({new['url']}):")
        return out


# --------------------------------------------------------------------------- Cubby
CUBBY_SCOPE = {"lease": ("leases", "leaseId"), "customer": ("customers", "customerId")}
CUBBY_BY_FACILITY = {"lead": ("leads", "leadId"), "task": ("tasks", "id")}
CUBBY_SKIP = {"updatedAt", "impliedPaidThroughDate"}


class Cubby(Source):
    """target: kind lease|customer|lead|task + id (lead and task also need facility),
    or kind new-leads + facility. Read with the read-only key; date filters are not
    trusted, so every comparison is done here."""
    name = "cubby"

    def h(self):
        k = read_env_value("CUBBY_READONLY_API_KEY")
        if not k:
            raise SourceError("the Cubby key is not saved on this computer (run watch setup)")
        return {"Authorization": "Bearer " + k, "Content-Type": "application/json"}

    def search(self, what, where):
        d = http_json(f"{cubby_base()}/{what}/search", {"where": where}, self.h())
        if d.get("errors"):
            raise SourceError(f"Cubby {what}/search refused: {d['errors']}")
        return (d.get("data") or {}).get(what, [])

    def what(self):
        t = self.target
        return f"Cubby {t['kind']} {t.get('id') or t.get('facility')}"

    def snapshot(self):
        t, kind = self.target, self.target["kind"]
        if kind == "new-leads":
            return {"leads": {l["leadId"]: {"status": l.get("status"), "source": l.get("source"),
                                            "customer": l.get("customerId"), "created": l.get("createdAt")}
                              for l in self.search("leads", {"facilityId": t["facility"]})}}
        if kind in CUBBY_SCOPE:
            what, key = CUBBY_SCOPE[kind]
            rows = self.search(what, {key: t["id"]})
        else:
            what, key = CUBBY_BY_FACILITY[kind]
            rows = [r for r in self.search(what, {"facilityId": t["facility"]}) if r.get(key) == t["id"]]
        if not rows:
            raise SourceError(f"Cubby has no {kind} {t['id']} that this key can read")
        rec = {k: v for k, v in rows[0].items() if k not in CUBBY_SKIP}
        notes = []
        note_key = {"lease": "leaseId", "customer": "customerId", "lead": "leadId"}.get(kind)
        if note_key:
            notes = [{"text": clip(n.get("text"), 500), "at": n.get("createdAt"), "by": n.get("createdBy")}
                     for n in self.search("notes", {note_key: t["id"]})]
        return {"record": json.loads(json.dumps(rec, sort_keys=True)), "notes": notes}

    def changes(self, base, new):
        if self.target["kind"] == "new-leads":
            added = [(i, l) for i, l in new["leads"].items() if i not in base["leads"]]
            return capped([f"New lead {i} (source {l['source']}, status {l['status']}, customer {l['customer']})"
                           for i, l in added])
        out = []
        b, n = base["record"], new["record"]
        for k in sorted(set(b) | set(n)):
            if b.get(k) != n.get(k):
                out.append(f"{k}: {clip(json.dumps(b.get(k)), 120)} -> {clip(json.dumps(n.get(k)), 120)}")
        seen = {(x["at"], x["text"]) for x in base["notes"]}
        out += [f"New note ({x['at']}): \"{x['text']}\"" for x in new["notes"] if (x["at"], x["text"]) not in seen]
        if out:
            out.insert(0, f"{self.what()} changed (who made a field change is not recorded by Cubby):")
        return capped(out)


# --------------------------------------------------------------------------- Quo
class Quo(Source):
    """target: participant (E.164) on one inbox (phone number id PN…) or all inboxes; or
    kind new-contacts + inbox. Inbound texts and calls (missed and voicemail included)
    count; the owner's team's outgoing ones only with include_own."""
    name = "quo"

    def h(self):
        k = read_env_value("QUO_API_KEY")
        if not k:
            raise SourceError("the Quo key is not saved on this computer (run watch setup)")
        return {"Authorization": k}

    def inboxes(self):
        if self.target.get("inbox"):
            return [self.target["inbox"]]
        return [p["id"] for p in http_json(f"{QUO}/phone-numbers", headers=self.h()).get("data", [])]

    def what(self):
        t = self.target
        if t.get("kind") == "new-contacts":
            return f"new callers or texters on Quo inbox {t['inbox']}"
        return f"Quo texts and calls with {t['participant']}" + (f" on {t['inbox']}" if t.get("inbox") else "")

    def snapshot(self):
        t = self.target
        if t.get("kind") == "new-contacts":
            d = http_json(f"{QUO}/conversations?phoneNumbers={t['inbox']}&maxResults=50", headers=self.h())
            return {"convs": {c["id"]: {"who": c.get("participants"), "at": c.get("createdAt")} for c in d.get("data", [])}}
        p = urllib.parse.quote(t["participant"])
        items = {}
        for pn in self.inboxes():
            for kind in ("messages", "calls"):
                d = http_json(f"{QUO}/{kind}?phoneNumberId={pn}&participants={p}&maxResults=50", headers=self.h())
                for x in d.get("data", []):
                    items[x["id"]] = {"kind": kind[:-1], "dir": x.get("direction"), "at": x.get("createdAt"),
                                      "status": x.get("status"), "text": clip(x.get("text"), 300) if kind == "messages" else "",
                                      "inbox": pn}
        return {"items": items}

    def changes(self, base, new):
        if self.target.get("kind") == "new-contacts":
            return capped([f"New conversation with {', '.join(c['who'] or [])} at {c['at']} (id {i})"
                           for i, c in new["convs"].items() if i not in base["convs"]])
        out = []
        for i, x in sorted(new["items"].items(), key=lambda kv: kv[1]["at"] or ""):
            if i in base["items"]:
                continue
            if x["dir"] != "incoming" and not self.opts.get("include_own"):
                continue
            if x["kind"] == "message":
                out.append(f"Text {x['dir']} from {self.target['participant']} at {x['at']}: \"{x['text']}\"")
            else:
                out.append(f"Call {x['dir']} with {self.target['participant']} at {x['at']}, status {x['status']} (id {i})")
        return capped(out)


# --------------------------------------------------------------------------- Slack
class Slack(Source):
    """target: channel id, optional thread ts. Read with the Slack app's token, which has groups:history
    only: private channels and threads it was added to. Public channels need channels:history, which
    is not approved, so they fail with Slack's own error. The owner's messages and bots are left out
    unless include_own / include_bots."""
    name = "slack"

    def h(self):
        # The owner's own read-only key (WATCH_SLACK_READ_TOKEN) sees every channel, DM and public
        # channel the owner can; without it, fall back to the app's own token, which sees only channels it was added to.
        tok = read_env_value("WATCH_SLACK_READ_TOKEN") or alert_bot_token()
        if not tok:
            raise NotSetUp("No Slack key is saved on this computer. Save one under Settings > Sources > Slack (WATCH_SLACK_READ_TOKEN or ALERT_BOT_TOKEN)")
        return {"Authorization": "Bearer " + tok}

    def what(self):
        t = self.target
        return f"Slack {'thread ' + t['thread'] + ' in ' if t.get('thread') else 'channel '}{t['channel']}"

    def snapshot(self):
        t = self.target
        if t.get("thread"):
            url = f"https://slack.com/api/conversations.replies?channel={t['channel']}&ts={t['thread']}&limit=200"
        else:
            url = f"https://slack.com/api/conversations.history?channel={t['channel']}&limit=100"
        d, msgs, cursor = {}, [], ""
        for page in range(MAX_PAGES + 1):
            if page == MAX_PAGES:       # say so: a reply past the last page would never be seen
                raise SourceError(f"the Slack thread {t['thread']} is too long to read in full; watch a newer thread")
            d = http_json(url + (f"&cursor={urllib.parse.quote(cursor)}" if cursor else ""), headers=self.h())
            msgs += d.get("messages") or []
            cursor = (d.get("response_metadata") or {}).get("next_cursor") if t.get("thread") and d.get("ok") else ""
            if not cursor:
                break
        if not d.get("ok"):
            hint = {"not_in_channel": " (add your Slack app to that channel)",
                    "channel_not_found": " (add your Slack app to that channel; public channels and direct messages cannot be read)",
                    "missing_scope": " (your Slack app needs the channels:history permission to read public channels)",
                    }.get(d.get("error"), "")
            raise SourceError(f"Slack refused reading {t['channel']}: {d.get('error')}{hint}")
        return {"msgs": {m["ts"]: {"user": m.get("user", ""), "bot": bool(m.get("bot_id") or m.get("subtype") == "bot_message"),
                                   "text": clip(m.get("text"), 400)} for m in msgs}}

    def changes(self, base, new):
        me = read_env_value("REPLY_WATCH_SLACK_USER") or local_config().get("slack_dm_user")
        out = []
        for ts, m in sorted(new["msgs"].items()):
            if ts in base["msgs"] or float(ts) <= self.target.get("since", 0):
                continue
            if m["bot"] and not self.opts.get("include_bots"):
                continue
            if m["user"] == me and not self.opts.get("include_own"):
                continue
            out.append(f"New Slack message from <@{m['user'] or 'bot'}> (ts {ts}): \"{m['text']}\"")
        return capped(out)

    def setup(self):
        self.target.setdefault("since", now())
        return self.target


# --------------------------------------------------------------------------- Google Chat
CHAT = "https://chat.googleapis.com/v1"


CHAT_ID = r"[A-Za-z0-9_-][A-Za-z0-9_.-]*"
CHAT_SKEW = 600                    # seconds this computer's clock may run ahead of Google's without missing a reply


def chat_id(value, kind, space=""):
    """The bare id from "AAAA" or "spaces/AAAA" (space), "BBBB" or "spaces/AAAA/threads/BBBB" (thread)."""
    prefix = "spaces/" if kind == "space" else f"spaces/{re.escape(space)}/threads/"
    found = re.fullmatch(f"(?:{prefix})?({CHAT_ID})", value)
    if not found:
        raise SourceError(f"not a Google Chat {kind} id: {value!r}")
    return found.group(1)


class GChat(Source):
    """target: space id, optional thread id; account (default: default_google). Read with a saved Google
    sign-in that has Chat access. The owner's messages and bots are left out unless include_own /
    include_bots."""
    name = "gchat"

    def login(self):
        return GoogleLogin(self.target.get("account") or default_google("chat"), "chat")

    def what(self):
        t = self.target
        return f"Google Chat {'thread in ' if t.get('thread') else ''}{t.get('name') or t['space']}"

    def setup(self):
        t = self.target
        t["space"] = chat_id(t["space"], "space")
        if t.get("thread"):
            t["thread"] = chat_id(t["thread"], "thread", t["space"])
        lg = self.login()
        t["account"] = lg.email            # a later change of the default must not move this watch
        t.setdefault("since", now())
        sub = lg.get("https://openidconnect.googleapis.com/v1/userinfo").get("sub")
        if not sub:
            raise SourceError(f"Google did not say which Google account {lg.email} is; sign in again")
        t["me"] = "users/" + sub
        try:
            space = lg.get(f"{CHAT}/spaces/{t['space']}")
            if space.get("displayName"):
                t["name"] = space["displayName"]
        except SourceError:
            pass                           # only the name is lost; reading messages is what counts
        return t

    def snapshot(self):
        t, lg = self.target, self.login()
        since = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(max(0, t.get("since", 0) - CHAT_SKEW)))
        # The margin also reads a few older messages; the starting picture holds them, so they never fire.
        flt = f'createTime > "{since}"'
        if t.get("thread"):
            flt += f" AND thread.name = spaces/{t['space']}/threads/{t['thread']}"
        query = {"pageSize": 100, "orderBy": "createTime desc", "filter": flt}
        msgs = {}
        for _ in range(5):
            d = lg.get(f"{CHAT}/spaces/{t['space']}/messages?" + urllib.parse.urlencode(query, quote_via=urllib.parse.quote))
            for m in d.get("messages", []):
                if "deletionMetadata" in m:
                    continue
                sender = m.get("sender") or {}
                msgs[m["name"]] = {"user": sender.get("name", ""), "bot": sender.get("type") == "BOT",
                                   "who": sender.get("displayName") or sender.get("email") or "someone",
                                   "text": clip(m.get("text"), 400) or "(attachment or card)",
                                   "at": m.get("createTime", "")}
            if not d.get("nextPageToken"):
                break
            query["pageToken"] = d["nextPageToken"]
        return {"msgs": msgs}

    def changes(self, base, new):
        out = []
        for name, m in sorted(new["msgs"].items(), key=lambda kv: kv[1]["at"]):
            if name in base["msgs"]:
                continue
            if m["bot"] and not self.opts.get("include_bots"):
                continue
            if m["user"] == self.target.get("me") and not self.opts.get("include_own"):
                continue
            out.append(f"New Google Chat message from {m['who']} at {m['at']}: \"{m['text']}\"")
        return capped(out)


# --------------------------------------------------------------------------- GitHub
GH_TIMEOUT = 30


def gh_bin():
    """The GitHub CLI executable, if one is installed in the usual macOS places or PATH."""
    env = os.environ.get("WATCH_GH_BIN")
    if env:
        return env
    for p in (os.path.expanduser("~/.local/bin/gh"), "/opt/homebrew/bin/gh", "/usr/local/bin/gh"):
        if os.path.exists(p):
            return p
    import shutil
    return shutil.which("gh") or ""


def gh_api(path):
    """Read one GitHub API endpoint through the owner's existing `gh` login (GET, read-only).
    The token stays inside the CLI; this process only ever sees the JSON answer."""
    exe = gh_bin()
    if not exe:
        raise SourceError("GitHub CLI (gh) is not installed on this computer; install it and run gh auth login")
    env = dict(os.environ, PATH=":".join([os.path.expanduser("~/.local/bin"), "/opt/homebrew/bin",
                                           "/usr/local/bin", "/usr/bin", "/bin"]))
    try:
        r = subprocess.run([exe, "api", "-X", "GET", path], capture_output=True, text=True, timeout=GH_TIMEOUT,
                           stdin=subprocess.DEVNULL, env=env)
    except FileNotFoundError:
        raise SourceError("GitHub CLI (gh) is not installed on this computer; install it and run gh auth login")
    except (OSError, subprocess.SubprocessError) as e:
        raise SourceError(f"GitHub CLI could not run: {type(e).__name__}")
    if r.returncode != 0:
        raise SourceError(f"GitHub CLI could not read {path}: {clip(r.stderr or r.stdout, 300)}")
    try:
        return json.loads(r.stdout or "null")
    except ValueError:
        raise SourceError(f"GitHub sent an answer that is not JSON for {path}: {clip(r.stdout, 200)}")


class GitHub(Source):
    """target: repo ("owner/name") and issue (an issue or pull-request number). Read-only through
    the existing GitHub CLI login (`gh auth login`). Watches comments, reviews, review comments,
    state/labels/assignees/requested reviewers, merge/draft state, and CI checks. The owner's own
    comments and reviews are left out unless include_own; bot authors unless include_bots."""
    name = "github"

    def _ids(self):
        repo = str(self.target.get("repo") or "").strip()
        issue = str(self.target.get("issue") or "").strip().lstrip("#")
        if not re.fullmatch(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", repo):
            raise SourceError("GitHub --repo must be owner/name")
        if not issue.isdigit() or int(issue) <= 0:
            raise SourceError("GitHub --issue must be an issue or pull-request number")
        return repo, issue

    def setup(self):
        repo, issue = self._ids()
        self.target["repo"], self.target["issue"] = repo, issue
        return self.target

    def me(self):
        d = gh_api("user")
        login = str(d.get("login") or "") if isinstance(d, dict) else ""
        if not login:
            raise SourceError("GitHub CLI is not signed in; run gh auth login")
        return login

    def what(self):
        return f"GitHub {self.target.get('repo', '')}#{self.target.get('issue', '')}"

    def snapshot(self):
        repo, num = self._ids()
        base = f"repos/{repo}"
        issue = gh_api(f"{base}/issues/{num}")
        if not isinstance(issue, dict) or not issue.get("number"):
            raise SourceError(f"GitHub issue or pull request {repo}#{num} was not found")
        pr = None
        if issue.get("pull_request"):
            pr = gh_api(f"{base}/pulls/{num}")
            if not isinstance(pr, dict):
                raise SourceError(f"GitHub pull request {repo}#{num} could not be read")

        def listing(path, key=None):
            out = []
            for page in range(1, MAX_PAGES + 1):      # GitHub lists the oldest first, so new ones are on the last page
                d = gh_api(path + (f"&page={page}" if page > 1 else ""))
                if key is not None:
                    d = d.get(key, []) if isinstance(d, dict) else []
                d = d if isinstance(d, list) else []
                out += d
                if len(d) < 100:
                    return out
            raise SourceError(f"{repo}#{num} has over {MAX_PAGES * 100} entries in one list, too many to read in full")

        comments = listing(f"{base}/issues/{num}/comments?per_page=100")
        reviews = listing(f"{base}/pulls/{num}/reviews?per_page=100") if pr else []
        review_comments = listing(f"{base}/pulls/{num}/comments?per_page=100") if pr else []
        checks = []
        if pr:
            sha = str((pr.get("head") or {}).get("sha") or "")
            if sha:
                for r in listing(f"{base}/commits/{sha}/check-runs?per_page=100", "check_runs"):
                    checks.append({
                        "id": f"run:{r.get('id')}",
                        "name": str(r.get("name") or "check"),
                        "status": str(r.get("status") or ""),
                        "conclusion": str(r.get("conclusion") or ""),
                    })
                st = gh_api(f"{base}/commits/{sha}/status")
                if isinstance(st, dict):
                    for s in st.get("statuses") or []:
                        state = str(s.get("state") or "")
                        checks.append({
                            "id": f"status:{s.get('context') or 'status'}",
                            "name": str(s.get("context") or "status"),
                            "status": "completed" if state in ("success", "failure", "error") else "in_progress",
                            "conclusion": state,
                        })
        checks.sort(key=lambda c: c["id"])
        return {
            "repo": repo, "issue": num, "url": str(issue.get("html_url") or ""),
            "title": str(issue.get("title") or ""), "state": str(issue.get("state") or ""),
            "is_pr": bool(pr), "merged": bool((pr or {}).get("merged")),
            "draft": bool((pr or {}).get("draft")),
            "labels": sorted(str((x or {}).get("name") or "") for x in issue.get("labels") or []),
            "assignees": sorted(str((x or {}).get("login") or "") for x in issue.get("assignees") or []),
            "reviewers": sorted(str((x or {}).get("login") or "") for x in (pr or {}).get("requested_reviewers") or []),
            "comments": [{"id": str(c.get("id")), "by": str((c.get("user") or {}).get("login") or ""),
                          "by_type": str((c.get("user") or {}).get("type") or "User"),
                          "at": to_ms(c.get("created_at")), "text": clip(c.get("body"), 500)} for c in comments],
            "reviews": [{"id": str(r.get("id")), "by": str((r.get("user") or {}).get("login") or ""),
                         "by_type": str((r.get("user") or {}).get("type") or "User"),
                         "at": to_ms(r.get("submitted_at")), "state": str(r.get("state") or ""), "text": clip(r.get("body"), 400)} for r in reviews],
            "review_comments": [{"id": str(c.get("id")), "by": str((c.get("user") or {}).get("login") or ""),
                                 "by_type": str((c.get("user") or {}).get("type") or "User"),
                                 "at": to_ms(c.get("created_at")), "path": str(c.get("path") or ""), "text": clip(c.get("body"), 350)}
                                for c in review_comments],
            "checks": checks,
        }

    def changes(self, base, new):
        rule = self.opts.get("rule", "any")
        include_own = bool(self.opts.get("include_own"))
        include_bots = bool(self.opts.get("include_bots"))
        own = "" if include_own or rule == "status" or rule == "checks" else self.me()

        def skip(x):
            if not include_own and x.get("by") == own:
                return True
            if not include_bots and (x.get("by_type") == "Bot" or str(x.get("by") or "").endswith("[bot]")):
                return True
            return False

        def before(x):
            """Written before the watch began, but missing from its baseline: older versions kept only the first 100."""
            return bool(x.get("at")) and x["at"] < (self.started - 600) * 1000

        out = []
        if rule in ("any", "comment"):
            old_ids = {c["id"] for c in base.get("comments", [])}
            for c in new.get("comments", []):
                if c["id"] in old_ids or skip(c) or before(c):
                    continue
                out.append(f"New comment by {c['by'] or 'someone'}: \"{c['text']}\"")
            old_rc_ids = {c["id"] for c in base.get("review_comments", [])}
            for c in new.get("review_comments", []):
                if c["id"] in old_rc_ids or skip(c) or before(c):
                    continue
                where = f" on {c['path']}" if c.get("path") else ""
                out.append(f"New review comment by {c['by'] or 'someone'}{where}: \"{c['text']}\"")
        if rule in ("any", "review"):
            old_reviews = {r["id"]: r for r in base.get("reviews", [])}
            for r in new.get("reviews", []):
                if skip(r) or r.get("state") == "PENDING":
                    continue
                label = r["state"].replace("_", " ").title() if r.get("state") else "Review"
                prev = old_reviews.get(r["id"])
                suffix = f": \"{r['text']}\"" if r.get("text") else ""
                if not prev and before(r):
                    continue
                if not prev:
                    out.append(f"New review by {r['by'] or 'someone'}: {label}{suffix}")
                elif prev.get("state") != r["state"] or prev.get("text") != r["text"]:
                    out.append(f"Review by {r['by'] or 'someone'} updated to {label}{suffix}")
        if rule in ("any", "status"):
            if new["title"] != base["title"]:
                out.append(f"Title changed from \"{base['title']}\" to \"{new['title']}\"")
            if new["state"] != base["state"]:
                out.append(f"State changed from {base['state']} to {new['state']}")
            if new["merged"] and not base["merged"]:
                out.append("Pull request merged")
            if new["draft"] != base["draft"]:
                out.append("Draft state cleared" if not new["draft"] else "Marked as draft")
            for key, label in (("labels", "Labels"), ("assignees", "Assignees"), ("reviewers", "Reviewers")):
                old_set, new_set = set(base.get(key, [])), set(new.get(key, []))
                added, removed = sorted(new_set - old_set), sorted(old_set - new_set)
                if added:
                    out.append(f"{label} added: {', '.join(added)}")
                if removed:
                    out.append(f"{label} removed: {', '.join(removed)}")
        if rule in ("any", "checks"):
            old_checks = {c["id"]: c for c in base.get("checks", [])}
            for c in new.get("checks", []):
                if c.get("status") != "completed" or c.get("conclusion") in ("", "skipped", "neutral"):
                    continue
                prev = old_checks.get(c["id"])
                if not prev or prev.get("status") != "completed" or prev.get("conclusion") != c.get("conclusion"):
                    out.append(f"Check \"{c['name']}\" completed: {c['conclusion']}")
        if out:
            out.insert(0, f"GitHub {new['repo']}#{new['issue']} \"{new['title']}\" ({new['url']}):")
        return capped(out)


# --------------------------------------------------------------------------- Command
COMMAND_TIMEOUT = 180


def line_changes(title, old, new):
    if new == old:
        return []
    import difflib
    diff = [d for d in difflib.unified_diff(old.splitlines(), new.splitlines(), lineterm="", n=0)
            if d[:1] in "+-" and not d.startswith(("+++", "---"))]
    return capped([title] + [d[0] + " " + clip(d[1:], 300) for d in diff])


class Command(Source):
    """target: cmd (argv list) and cwd. Runs a read-only command and fires when its stdout
    changes. A nonzero exit or a timeout is a failed read, never a change, so a sign-in
    hiccup does not fire the watch. The command should print only what matters (one
    record's status, not a whole page), since any difference in its output counts."""
    name = "command"

    def what(self):
        return f"command {os.path.basename(self.target['cmd'][0])} {' '.join(self.target['cmd'][1:])}"[:200]

    def setup(self):
        self.target.setdefault("cwd", os.getcwd())
        return self.target

    def snapshot(self):
        t = self.target
        env = dict(os.environ, PATH=":".join([os.path.expanduser("~/.local/bin"), "/opt/homebrew/bin",
                                               "/usr/local/bin", "/usr/bin", "/bin"]))
        try:
            r = subprocess.run(t["cmd"], cwd=t.get("cwd") or None, capture_output=True, text=True,
                               timeout=self.opts.get("timeout", COMMAND_TIMEOUT), stdin=subprocess.DEVNULL, env=env)
        except (OSError, subprocess.SubprocessError) as e:
            raise SourceError(f"command failed to run: {e!r}")
        if r.returncode != 0:
            raise SourceError(f"command exited {r.returncode}: {clip(r.stderr or r.stdout, 300)}")
        return {"out": r.stdout.strip()}

    def changes(self, base, new):
        return line_changes("Command output changed (- before, + now):", base["out"], new["out"])


# --------------------------------------------------------------------------- custom API connectors
# A connector the owner added in the panel: config.json "custom_apis" {slug: {name, url, key_name, header, prefix}}.
API_MAX_BYTES = 2_000_000
# Keys that belong to a built-in tool are never sent to an address the owner typed in.
RESERVED_KEYS = ("CLICKUP_API_TOKEN", "QUO_API_KEY", "CUBBY_READONLY_API_KEY", "COMPOSIO_CONSUMER_KEY",
                 "ALERT_BOT_TOKEN", "WATCH_SLACK_READ_TOKEN", "HEALTHCHECKS_IO_API_KEY")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the key to wherever it points."""

    def redirect_request(self, *a, **k):
        return None


def custom_apis():
    c = local_config().get("custom_apis")
    return c if isinstance(c, dict) else {}


def _join(base, path):
    """base address plus --path. The scheme and host always stay the base's."""
    u = urllib.parse.urlparse(base)
    extra, _, query = path.partition("?")
    if extra:
        u = u._replace(path=u.path.rstrip("/") + "/" + extra.lstrip("/"))
    return urllib.parse.urlunparse(u._replace(query="&".join(q for q in (u.query, query) if q)))


def _curl_get(url, headers):
    """One GET with curl, for hosts this computer's Python cannot do TLS with. No redirects are followed
    (no -L), and the key goes in on stdin, never argv. Returns (status, body)."""
    def q(text):
        return text.replace("\\", "\\\\").replace('"', '\\"')
    # globoff: brackets and braces in a query are sent as written, one request
    cfg = [f'url = "{q(url)}"', "globoff", "silent", "show-error", "max-time = 30", f"max-filesize = {API_MAX_BYTES}",
           'write-out = "\\n%{http_code}"'] + [f'header = "{q(k)}: {q(v)}"' for k, v in headers.items()]
    try:
        # -q first: a ~/.curlrc could turn on redirects, which would carry the key elsewhere
        r = subprocess.run(["curl", "-q", "--config", "-"], input=("\n".join(cfg) + "\n").encode(),
                           capture_output=True, timeout=40)
    except (OSError, subprocess.SubprocessError) as e:
        raise SourceError(f"curl could not run: {type(e).__name__}")
    if r.returncode != 0:
        raise SourceError(f"curl could not reach {urllib.parse.urlparse(url).netloc} (curl exit {r.returncode})")
    body, _, code = r.stdout.rpartition(b"\n")
    return int(code or 0), body


class Api(Source):
    """target: connector (a slug in custom_apis), optional path under its address, optional ignore_keys.
    One read-only GET; fires when the answer changes."""
    name = "api"

    def conn(self):
        c = custom_apis().get(self.target.get("connector"))
        if not isinstance(c, dict):
            raise SourceError(f"no custom connector named {self.target.get('connector')!r} "
                              f"(there are: {', '.join(sorted(custom_apis())) or 'none'})")
        return c

    def what(self):
        return f"{self.conn().get('name') or self.target['connector']} API {self.target.get('path') or ''}".strip()

    def setup(self):
        keys = self.target.get("ignore_keys") or []
        if isinstance(keys, str):
            keys = [k.strip() for k in keys.split(",") if k.strip()]
        self.target["ignore_keys"] = keys
        return self.target

    def snapshot(self):
        c = self.conn()
        url = str(c.get("url") or "")
        u = urllib.parse.urlparse(url)
        local = u.hostname == "127.0.0.1"    # plain http only for a server on this computer
        if not u.hostname or "@" in u.netloc or not (u.scheme == "https" or (u.scheme == "http" and local)):
            raise SourceError("the connector's address must start with https://")
        path = self.target.get("path")
        if path:
            url = _join(url, path)
        if any(ch <= " " or ch in '"\\' for ch in url):
            raise SourceError("the address or --path has a space, quote, backslash or line break; encode it (%20)")
        headers, key = {"Accept": "application/json", "User-Agent": "orca-watches"}, ""
        name = c.get("key_name")
        if name:
            if name in RESERVED_KEYS:
                raise SourceError(f"{name} belongs to a built-in tool and is not sent to a custom address")
            key = keychain_get(name)
            if not key:
                raise SourceError(f"the key {name} is not saved on this computer")
            headers[c.get("header") or "Authorization"] = (c.get("prefix") or "") + key
        def refused(code, body):
            text = body[:2000].decode(errors="replace")
            if key:
                text = text.replace(key, "***")
            return SourceError(f"HTTP {code} from {u.netloc}: {clip(text, 300)}")

        try:
            opener = urllib.request.build_opener(_NoRedirect)
            with opener.open(urllib.request.Request(url, headers=headers), timeout=30) as r:
                raw = r.read(API_MAX_BYTES + 1)
        except urllib.error.HTTPError as e:
            raise refused(e.code, e.read(2000))
        except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError) as e:
            reason = str(getattr(e, "reason", e))
            if "SSL" not in reason and "TLS" not in reason:
                raise SourceError(f"network error reaching {u.netloc}: {type(e).__name__}")
            code, raw = _curl_get(url, headers)
            if not 200 <= code < 300:
                raise refused(code, raw)
        if len(raw) > API_MAX_BYTES:
            raise SourceError("the answer is over 2 MB; give a narrower --path")
        text = raw.decode(errors="replace")
        if key:
            text = text.replace(key, "***")     # an answer that echoes the key must not be saved
        ignore = set(self.target.get("ignore_keys") or [])

        def strip(v):
            if isinstance(v, dict):
                return {k: strip(x) for k, x in v.items() if k not in ignore}
            return [strip(x) for x in v] if isinstance(v, list) else v

        try:
            text = json.dumps(strip(json.loads(text)), indent=1, sort_keys=True)
        except ValueError:
            pass
        return {"out": text.strip()}

    def changes(self, base, new):
        return line_changes("API answer changed (- before, + now):", base["out"], new["out"])


SOURCES = {s.name: s for s in (Gmail, ClickUp, GitHub, Sheets, Drive, Cubby, Quo, Slack, GChat, Command, Api)}

import mcp_source  # noqa: E402,F401  registers "mcp" (any local connector) in SOURCES itself; last, as it imports this module
