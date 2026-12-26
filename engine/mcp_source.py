"""The mcp source: a watch on one read-only tool of any connector that runs on this computer
(a "stdio" server listed in ~/.claude.json or a project's .mcp.json).

Each check starts the connector, sends initialize, notifications/initialized, tools/list and
tools/call over newline-delimited JSON-RPC, then kills it (and anything it started). The whole
exchange has one time limit (60 s). The tool's text, with --ignore-keys removed from any JSON
in it, is the snapshot; any other change fires.

The watch file keeps only the connector's NAME, the tool, its arguments and the ignore-keys.
How to start the connector (command, arguments, private settings) is read from the config
at every check and never stored or printed, since those settings can hold keys.

Python 3.9, standard library only.
"""
import json
import os
import select
import signal
import subprocess
import time

import sources as S

DEFAULT_TIMEOUT = 60
PROTOCOL = "2025-06-18"
WRITE_WORDS = S.WRITE_WORDS   # the same list watch.py uses for pickups
PATH_DIRS = [os.path.expanduser("~/.local/bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]


def claude_json():
    return os.path.expanduser(os.environ.get("WATCH_CLAUDE_JSON", "~/.claude.json"))


def _read_json(path):
    try:
        with open(path) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def servers(cwd=None):
    """({name: config}, {names held back}) as Claude Code resolves them for this folder.
    Precedence, highest first: the folder's entry in ~/.claude.json, the folder's own .mcp.json
    (only the connectors Claude Code has approved there), then the user level in ~/.claude.json.
    A .mcp.json connector that was never approved is held back, never started: anyone can put a
    .mcp.json in a folder, and starting it would run whatever command it names."""
    top = _read_json(claude_json())
    found = dict(top.get("mcpServers") or {})
    held = set()
    if cwd:
        projects = top.get("projects") or {}
        proj = projects.get(os.path.realpath(cwd)) or projects.get(cwd) or {}
        enabled = set(proj.get("enabledMcpjsonServers") or [])
        disabled = set(proj.get("disabledMcpjsonServers") or [])
        allow_all = proj.get("enableAllProjectMcpServers") is True
        for name, conf in (_read_json(os.path.join(cwd, ".mcp.json")).get("mcpServers") or {}).items():
            if name not in disabled and (allow_all or name in enabled):
                found[name] = conf
            else:
                held.add(name)
        found.update(proj.get("mcpServers") or {})
        held -= set(found)
    return found, held


def all_servers(cwd=None):
    return servers(cwd)[0]


def is_local(conf):
    return bool(conf.get("command")) and conf.get("type", "stdio") == "stdio"


def lives_online(name):
    return S.SourceError(f"Only connectors that run on this computer can wake a watch; {name} lives online, "
                         "so Claude reads it when the watch fires instead.")


def not_approved(name):
    return S.SourceError(f"{name} is this folder's own connector and has not been approved in Claude Code, "
                         "so a watch will not start it. Approve it in Claude Code first (it asks when a session "
                         "opens in this folder), then start the watch again.")


def find_server(name, cwd=None):
    found, held = servers(cwd)
    if name in held:
        raise not_approved(name)
    conf = found.get(name)
    if not conf or not is_local(conf):
        raise lives_online(name)
    return conf


def mcp_tool_allowed(tool):
    """None when a watch may call this tool; otherwise one plain sentence saying why not."""
    name = tool.get("name", "")
    low = name.lower()
    for w in WRITE_WORDS:
        if w in low:
            return f'{name} has "{w}" in its name, so it may change something; a watch only reads.'
    if (tool.get("annotations") or {}).get("readOnlyHint") is not True:
        return f"{name}: the connector does not mark it read-only, so a watch will not call it."
    return None


def timeout():
    try:
        return float(os.environ.get("WATCH_MCP_TIMEOUT", DEFAULT_TIMEOUT))
    except ValueError:
        return DEFAULT_TIMEOUT


class Session:
    """One connector run: start, talk, always kill (with everything it started)."""

    def __init__(self, name, conf, cwd=None):
        self.name, self.conf = name, conf
        self.deadline = time.time() + timeout()
        self.buf, self.next_id, self.proc = b"", 1, None
        self.cwd = cwd if cwd and os.path.isdir(cwd) else None

    def __enter__(self):
        env = dict(os.environ)
        env["PATH"] = ":".join(PATH_DIRS + [p for p in env.get("PATH", "").split(":") if p and p not in PATH_DIRS])
        env.update({k: str(v) for k, v in (self.conf.get("env") or {}).items()})
        try:
            self.proc = subprocess.Popen([self.conf["command"]] + [str(a) for a in self.conf.get("args") or []],
                                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                         env=env, cwd=self.cwd, start_new_session=True)
        except OSError as e:
            raise S.SourceError(f"could not start the {self.name} connector: {e.strerror or e.__class__.__name__}")
        return self

    def __exit__(self, *exc):
        self.kill()
        return False

    def kill(self):
        p = self.proc
        if not p:
            return
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except OSError:
            pass
        try:
            p.kill()
        except OSError:
            pass
        for f in (p.stdin, p.stdout):
            try:
                f.close()
            except (OSError, ValueError):
                pass
        try:
            p.wait(timeout=5)
        except subprocess.SubprocessError:
            pass

    def send(self, obj):
        try:
            self.proc.stdin.write((json.dumps(obj) + "\n").encode())
            self.proc.stdin.flush()
        except (OSError, ValueError):
            raise S.SourceError(f"the {self.name} connector closed before answering")

    def _line(self):
        fd = self.proc.stdout.fileno()
        while b"\n" not in self.buf:
            left = self.deadline - time.time()
            if left <= 0:
                raise S.SourceError(f"the {self.name} connector did not answer within {int(timeout())} seconds")
            ready, _, _ = select.select([fd], [], [], left)
            if not ready:
                continue
            chunk = os.read(fd, 65536)
            if not chunk:
                raise S.SourceError(f"the {self.name} connector stopped before answering")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\n", 1)
        return line

    def request(self, method, params=None):
        mid = self.next_id
        self.next_id += 1
        self.send({"jsonrpc": "2.0", "id": mid, "method": method, "params": params or {}})
        while True:
            try:
                msg = json.loads(self._line())
            except ValueError:
                continue                     # a log line on stdout
            if not isinstance(msg, dict) or msg.get("id") != mid or "method" in msg:
                continue                     # a notification, or a request from the server
            if msg.get("error"):
                raise S.SourceError(f"the {self.name} connector refused the request: "
                                    f"{S.clip(str((msg['error'] or {}).get('message', '')), 200)}")
            return msg.get("result") or {}

    def open(self):
        self.request("initialize", {"protocolVersion": PROTOCOL, "capabilities": {},
                                    "clientInfo": {"name": "watch", "version": "0.2"}})
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return self

    def tools(self):
        out, cursor = [], None
        for _ in range(20):
            res = self.request("tools/list", {"cursor": cursor} if cursor else {})
            out += res.get("tools") or []
            cursor = res.get("nextCursor")
            if not cursor:
                break
        return out


def strip_keys(value, keys):
    if isinstance(value, dict):
        return {k: strip_keys(v, keys) for k, v in value.items() if k not in keys}
    if isinstance(value, list):
        return [strip_keys(v, keys) for v in value]
    return value


def is_json(text):
    try:
        json.loads(text)
        return True
    except ValueError:
        return False


def clean_text(text, keys):
    if not keys or not is_json(text):
        return text
    data = json.loads(text)
    return json.dumps(strip_keys(data, set(keys)), sort_keys=True, indent=1)


class Mcp(S.Source):
    """target: server (name), tool, args (dict), ignore_keys (list), cwd."""
    name = "mcp"

    def what(self):
        return f"{self.target.get('server')} connector, {self.target.get('tool')}"

    def setup(self):
        self.target.setdefault("cwd", os.getcwd())
        self.target.setdefault("args", {})
        self.target.setdefault("ignore_keys", [])
        return self.target

    def snapshot(self):
        t = self.target
        server, tool = t["server"], t["tool"]
        conf = find_server(server, t.get("cwd"))
        with Session(server, conf, t.get("cwd")) as s:
            s.open()
            spec = next((x for x in s.tools() if x.get("name") == tool), None)
            if spec is None:
                raise S.SourceError(f"the {server} connector has no tool named {tool}")
            why = mcp_tool_allowed(spec)
            if why:
                raise S.SourceError(f"{server}: {why}")
            res = s.request("tools/call", {"name": tool, "arguments": t.get("args") or {}})
        texts = [c.get("text", "") for c in res.get("content") or [] if isinstance(c, dict) and c.get("type") == "text"]
        if res.get("isError"):
            raise S.SourceError(f"{server} {tool} returned an error: {S.clip(' '.join(texts), 300)}")
        if not texts and res.get("structuredContent") is not None:
            texts = [json.dumps(res["structuredContent"], sort_keys=True)]
        self.json_seen = any(is_json(x) for x in texts)
        return {"out": "\n".join(clean_text(x, t.get("ignore_keys") or []) for x in texts).strip()}

    def start_notes(self):
        """Lines `start` prints after the first read."""
        if self.target.get("ignore_keys") and not getattr(self, "json_seen", True):
            return ["NOTE: --ignore-keys only works when the tool answers in JSON; this tool answers in plain "
                    "text, so every change in its text fires."]
        return []

    def changes(self, base, new):
        if new["out"] == base["out"]:
            return []
        import difflib
        diff = [d for d in difflib.unified_diff(base["out"].splitlines(), new["out"].splitlines(), lineterm="", n=0)
                if d[:1] in "+-" and not d.startswith(("+++", "---"))]
        return S.capped([f"{self.what()} changed (- before, + now):"] + [d[0] + " " + S.clip(d[1:], 300) for d in diff])


S.SOURCES[Mcp.name] = Mcp     # works whichever of the two modules is imported first


def check_lines(say, cwd=None):
    """check-sources: one PASS/FAIL line per local connector. Returns the number that failed."""
    bad = 0
    found, held = servers(cwd)
    for name in sorted(held):
        say(f"SKIP  connector {name} (this folder's own connector, not approved in Claude Code)")
    for name, conf in sorted(found.items()):
        if not isinstance(conf, dict) or not is_local(conf):
            continue
        try:
            with Session(name, conf, cwd) as s:
                tools = s.open().tools()
            ro = sum(1 for x in tools if mcp_tool_allowed(x) is None)   # marked read-only AND passes the name filter
            say(f"PASS  connector {name} (connected, {ro} read-only tools of {len(tools)})")
        except S.SourceError as e:
            bad += 1
            say(f"FAIL  connector {name}: {e}")
    return bad
