"""Custom API connector source. Run: python3 -m unittest discover -s tests"""
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOME = tempfile.mkdtemp()
os.environ.update(WATCH_HOME=HOME, WATCH_NO_KEYCHAIN="1")
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engine"))
import sources as S  # noqa: E402

SEEN = []
BODY = {"items": [{"id": 1, "state": "open", "fetchedAt": 1}]}


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        SEEN.append((self.path, self.headers.get("Authorization")))
        if "redirect-me" in self.path:
            self.send_response(302)
            self.send_header("Location", "/elsewhere")
            self.end_headers()
            return
        if "denied" in self.path:
            self.send_response(401)
            self.end_headers()
            self.wfile.write(b"bad key sekret")
            return
        self.send_response(200)
        self.end_headers()
        body = {"sent": self.headers.get("Authorization")} if "echo" in self.path else BODY
        self.wfile.write(json.dumps(body).encode())


class ApiSource(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{cls.srv.server_port}"
        conn = {"name": "Demo", "url": base + "/v1", "key_name": "DEMO_KEY", "header": "Authorization", "prefix": "Bearer "}
        with open(S.CONFIG, "w") as f:
            json.dump({"custom_apis": {"demo": conn, "open": {"name": "Open", "url": base + "/v1"}}}, f)
        S.keychain_get = lambda name: "sekret" if name == "DEMO_KEY" else ""

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()

    def src(self, **target):
        return S.SOURCES["api"]({"connector": "demo", **target})

    def test_sends_key_and_reports_a_change(self):
        s = self.src(path="/issues?x=1", ignore_keys=["fetchedAt"])
        base = s.snapshot()
        self.assertEqual(SEEN[-1], ("/v1/issues?x=1", "Bearer sekret"))
        BODY["items"][0]["fetchedAt"] = 2
        self.assertEqual(s.changes(base, s.snapshot()), [])
        BODY["items"][0]["state"] = "done"
        self.assertIn("done", "\n".join(s.changes(base, s.snapshot())))

    def test_path_cannot_leave_the_host(self):
        self.src(path="@evil.example/x").snapshot()
        self.assertEqual(SEEN[-1][0], "/v1/@evil.example/x")

    def test_no_key_connector(self):
        S.SOURCES["api"]({"connector": "open"}).snapshot()
        self.assertIsNone(SEEN[-1][1])

    def test_redirect_is_refused(self):
        before = len(SEEN)
        with self.assertRaises(S.SourceError):
            self.src(path="redirect-me").snapshot()
        self.assertNotIn("/elsewhere", [p for p, _ in SEEN[before:]])

    def test_error_never_shows_the_key(self):
        with self.assertRaises(S.SourceError) as e:
            S.SOURCES["api"]({"connector": "demo", "path": "denied"}).snapshot()
        self.assertNotIn("sekret", str(e.exception))

    def test_key_echoed_in_an_answer_is_hidden(self):
        out = S.SOURCES["api"]({"connector": "demo", "path": "echo"}).snapshot()["out"]
        self.assertNotIn("sekret", out)

    def test_query_strings_join_cleanly(self):
        self.src(path="?state=open").snapshot()
        self.assertEqual(SEEN[-1][0], "/v1?state=open")
        self.src(path="/42?x=1").snapshot()
        self.assertEqual(SEEN[-1][0], "/v1/42?x=1")

    def test_password_in_address_is_refused_without_showing_it(self):
        with open(S.CONFIG) as f:
            cfg = json.load(f)
        cfg["custom_apis"]["pw"] = {"name": "PW", "url": "https://:hunter2@127.0.0.1:1/v1"}
        with open(S.CONFIG, "w") as f:
            json.dump(cfg, f)
        with self.assertRaises(S.SourceError) as e:
            S.SOURCES["api"]({"connector": "pw"}).snapshot()
        self.assertNotIn("hunter2", str(e.exception))

    def test_path_with_quotes_or_line_breaks_is_refused(self):
        for bad in ('a"b', "a\nurl = x"):
            with self.assertRaises(S.SourceError):
                self.src(path=bad).snapshot()

    def test_falls_back_to_curl_when_python_cannot_do_tls(self):
        real = S.urllib.request.build_opener

        class NoTls:
            def open(self, *a, **k):
                raise S.urllib.error.URLError("[SSL: TLSV1_ALERT_PROTOCOL_VERSION]")

        S.urllib.request.build_opener = lambda *a: NoTls()
        try:
            out = self.src().snapshot()["out"]
            self.assertIn("state", out)
            self.assertEqual(SEEN[-1][1], "Bearer sekret")
            with self.assertRaises(S.SourceError):
                self.src(path="redirect-me").snapshot()
        finally:
            S.urllib.request.build_opener = real

    def test_curl_ignores_curlrc_and_takes_brackets_as_they_are(self):
        home = tempfile.mkdtemp()
        with open(os.path.join(home, ".curlrc"), "w") as f:
            f.write("location\n")
        old = os.environ.get("HOME")
        os.environ["HOME"] = home
        try:
            base = f"http://127.0.0.1:{self.srv.server_port}"
            before = len(SEEN)
            self.assertEqual(S._curl_get(base + "/redirect-me", {"Authorization": "Bearer sekret"})[0], 302)
            self.assertEqual(S._curl_get(base + "/v1?filter[status]=open&a={x,y}", {})[0], 200)
            self.assertEqual([p for p, _ in SEEN[before:]], ["/redirect-me", "/v1?filter[status]=open&a={x,y}"])
        finally:
            os.environ["HOME"] = old

    def test_unknown_connector(self):
        with self.assertRaises(S.SourceError):
            S.SOURCES["api"]({"connector": "nope"}).snapshot()


if __name__ == "__main__":
    unittest.main()
