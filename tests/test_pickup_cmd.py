"""Closed-session write-ups: any agent, a model on this computer or the person's own command, never able to act."""
import http.server
import json
import os
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

os.environ.setdefault("WATCH_HOME", tempfile.mkdtemp())
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engine"))
import watch  # noqa: E402

PROJECT = tempfile.mkdtemp()
SKIPS = ("--dangerously-skip-permissions", "--yolo", "-y", "--always-approve", "--auto", "--approve", "-a", "--full-auto", "bypassPermissions")
TEXT_ONLY = ("antigravity", "gemini", "opencode", "grok", "pi")


def record(**over):
    return dict({"id": "c0ffee01", "cwd": PROJECT, "what": "x", "source": "gmail", "status": "picking_up",
                 "pending": {"changes": ["Sam wrote back"]}}, **over)


class PickupCommandTests(unittest.TestCase):
    def setUp(self):
        watch.save_config({})

    def run_on(self, spec, found=lambda name: f"/bin/{name}", stdout="ok", code=0):
        done = type("R", (), {"returncode": code, "stdout": stdout, "stderr": "boom"})()
        with patch.object(watch, "_find_cli", side_effect=found), patch.object(watch, "claude_bin", return_value=found("claude")), \
                patch.object(watch.subprocess, "run", return_value=done) as run:
            return run, watch._run_pickup_spec(record(), spec)

    def test_codex_runs_in_its_read_only_sandbox(self):
        run, (ok, _) = self.run_on("codex:gpt-x")
        cmd = run.call_args.args[0]
        self.assertTrue(ok)
        self.assertEqual(cmd[cmd.index("--sandbox") + 1], "read-only")
        self.assertEqual(cmd[cmd.index("-m") + 1], "gpt-x")

    def test_codex_runs_without_the_persons_connectors(self):
        cmd = self.run_on("codex:gpt-x")[0].call_args.args[0]
        self.assertIn("--ignore-user-config", cmd)
        self.assertEqual([cmd[i + 1] for i, x in enumerate(cmd) if x == "--disable"], ["apps", "plugins"])

    def test_gemini_is_denied_every_tool_by_a_policy_that_is_installed(self):
        # Plan mode alone is no block: without a person there, Gemini may leave it and approve everything itself.
        cmd = self.run_on("gemini:m")[0].call_args.args[0]
        policy = cmd[cmd.index("--policy") + 1]
        with open(policy) as f:
            text = f.read()
        self.assertIn('toolName = "*"', text)
        self.assertIn('decision = "deny"', text)
        self.assertIn(os.path.basename(policy), watch.STABLE_FILES)

    def test_opencode_runs_as_an_agent_of_our_own_so_the_persons_settings_cannot_reopen_it(self):
        for version, mine, theirs in (("1.19.6", "agent", "agents"), ("opencode v2.5.1", "agents", "agent")):
            run, _ = self.run_on("opencode:m", stdout=version)
            cmd, sent = run.call_args.args[0], json.loads(run.call_args.kwargs["env"]["OPENCODE_CONFIG_CONTENT"])
            self.assertIn(cmd[cmd.index("--agent") + 1], sent[mine])
            self.assertNotIn(theirs, sent)
            self.assertEqual("--standalone" in cmd, version.startswith("opencode v2"))
            self.assertEqual("permission" in sent, version.startswith("1"))   # OpenCode 1 refuses the other name

    def test_an_older_pi_is_not_given_an_option_it_does_not_know(self):
        self.assertIn("--no-mcp", self.run_on("pi:m", stdout="  --no-mcp   Disable MCP")[0].call_args.args[0])
        self.assertNotIn("--no-mcp", self.run_on("pi:m", stdout="usage")[0].call_args.args[0])

    def test_output_that_is_not_text_is_a_result_not_a_crash(self):
        watch.save_config({"pickup_model": "custom", "pickup_command": ["/usr/bin/printf", "fine \\377"]})
        ok, text = watch.run_pickup(record(pending={"changes": ["a\0b"]}))
        self.assertTrue(ok)
        self.assertIn("fine", text)

    def test_a_stray_zero_byte_in_a_message_does_not_stop_the_run(self):
        self.assertNotIn("\0", watch.pickup_prompt(record(pending={"changes": ["a\0b"]})))

    def test_an_old_default_nobody_chose_does_not_insist_on_claude(self):
        watch.save_config({"pickup_model": "sonnet"})
        with patch.object(watch, "claude_bin", return_value=""), patch.object(watch, "_find_cli", side_effect=lambda n: "/x" if n == "codex" else ""), \
                patch.object(watch, "_run_pickup_spec", return_value=(True, "x")) as run:
            watch.run_pickup(record())
        self.assertEqual(run.call_args.args[1], "codex:")

    def test_write_ups_turned_off_are_not_reported_as_a_failure(self):
        with open(watch.write_pickup(record(), watch.PICKUP_OFF, False)) as f:
            text = f.read()
        self.assertNotIn("did not finish", text)
        self.assertIn("turned off", text)

    def test_an_agent_that_is_not_installed_is_not_run(self):
        for agent in ("codex",) + TEXT_ONLY:
            run, (ok, text) = self.run_on(f"{agent}:m", found=lambda name: "")
            self.assertFalse(ok)
            self.assertIn("not found", text)
            run.assert_not_called()

    def test_every_other_agent_writes_with_its_tools_blocked_and_outside_the_project(self):
        blocks = {"antigravity": '"deny"', "gemini": "plan", "opencode": '"deny"', "grok": "dontAsk", "pi": "--no-tools"}
        for agent in TEXT_ONLY:
            run, (ok, text) = self.run_on(f"{agent}:some/model", stdout="\x1b[0m## What changed\nSam wrote back.")
            cmd, kw = run.call_args.args[0], run.call_args.kwargs
            self.assertTrue(ok, agent)
            self.assertTrue(text.endswith("## What changed\nSam wrote back."), agent)
            self.assertIn("some/model", cmd, agent)
            self.assertIn(blocks[agent], " ".join(cmd) + kw["env"].get("OPENCODE_CONFIG_CONTENT", ""), agent)
            self.assertEqual(kw["cwd"], watch.PICKUP_ROOM, agent)
            self.assertNotIn(PROJECT, " ".join(cmd), agent)
            self.assertFalse(set(cmd) & set(SKIPS), agent)

    def test_antigravity_is_denied_every_kind_of_action(self):
        run, _ = self.run_on("antigravity:m")
        cmd = run.call_args.args[0]
        deny = json.loads(cmd[cmd.index("--settings") + 1])["permissions"]["deny"]
        for kind in ("command", "write_file", "read_file", "read_url", "execute_url", "mcp"):
            self.assertIn(f"{kind}(*)", deny)

    def test_an_agent_without_tools_is_not_told_to_use_them(self):
        run, _ = self.run_on("antigravity:m")
        text = " ".join(run.call_args.args[0])
        self.assertIn("Sam wrote back", text)
        self.assertNotIn("read-only tools", text)
        self.assertNotIn("read files there", text)

    def test_a_failed_run_says_which_agent_and_why(self):
        _, (ok, text) = self.run_on("gemini:m", stdout="", code=1)
        self.assertFalse(ok)
        self.assertIn("gemini", text)
        self.assertIn("boom", text)

    def test_with_nothing_chosen_it_uses_an_agent_that_is_here(self):
        for here, want in ((("claude", "agy"), "claude:sonnet"), (("agy", "opencode"), "antigravity:"), (("pi",), "pi:")):
            with patch.object(watch, "claude_bin", return_value="/c" if "claude" in here else ""), \
                    patch.object(watch, "_find_cli", side_effect=lambda n: "/x" if n in here else ""), \
                    patch.object(watch, "_run_pickup_spec", return_value=(True, "x")) as run:
                watch.run_pickup(record())
            self.assertEqual(run.call_args.args[1], want)

    def test_an_agent_without_a_model_uses_its_own_default(self):
        for agent in ("codex",) + TEXT_ONLY:
            run, (ok, _) = self.run_on(f"{agent}:")
            self.assertTrue(ok)
            self.assertFalse({"-m", "--model"} & set(run.call_args.args[0]), agent)

    def test_nothing_to_write_with_says_so(self):
        with patch.object(watch, "claude_bin", return_value=""), patch.object(watch, "_find_cli", return_value=""):
            ok, text = watch.run_pickup(record())
        self.assertFalse(ok)
        self.assertIn("Settings → Models", text)

    def test_off_sends_nothing_to_any_model(self):
        watch.save_config({"pickup_model": "off", "pickup_backup_model": "codex:x"})
        with patch.object(watch, "_run_pickup_spec", side_effect=AssertionError("must not run")):
            ok, text = watch.run_pickup(record())
        self.assertFalse(ok)
        self.assertIn("turned off", text)

    def test_the_persons_own_command_gets_the_text_on_its_input(self):
        out = os.path.join(PROJECT, "seen.txt")
        watch.save_config({"pickup_model": "custom", "pickup_command": ["/bin/sh", "-c", f"tee '{out}' >/dev/null; pwd; echo fine"]})
        ok, text = watch.run_pickup(record())
        self.assertTrue(ok, text)
        self.assertIn("fine", text)
        self.assertIn("pickup-room", text)
        with open(out) as f:
            self.assertIn("Sam wrote back", f.read())

    def test_the_backup_can_be_a_command_too(self):
        watch.save_config({"pickup_model": "codex:x", "pickup_backup_model": "custom", "pickup_backup_command": ["/bin/echo", "from the backup"]})
        with patch.object(watch, "_find_cli", return_value=""):
            ok, text = watch.run_pickup(record())
        self.assertTrue(ok, text)
        self.assertIn("from the backup", text)

    def test_a_custom_choice_with_no_command_falls_back_to_an_agent(self):
        watch.save_config({"pickup_model": "custom"})
        with patch.object(watch, "claude_bin", return_value="/c"), patch.object(watch, "_run_pickup_spec", return_value=(True, "x")) as run:
            watch.run_pickup(record())
        self.assertEqual(run.call_args.args[1], "claude:sonnet")


class LocalModelTests(unittest.TestCase):
    """A model server on this computer (Ollama, LM Studio, llama.cpp)."""
    def setUp(self):
        test = self
        self.posts, self.status, self.reply = [], None, "<think>hmm</think>## What changed\nSam wrote back."

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def answer(self, body):
                b = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(b)))
                self.end_headers()
                self.wfile.write(b)

            def do_GET(self):
                self.answer([{"is_processing": False}] if self.path.startswith("/slots")
                            else {"data": [dict({"id": "big/model"}, **({"status": {"value": test.status}} if test.status else {}))]})

            def do_POST(self):
                test.posts.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.answer({"choices": [{"message": {"content": test.reply}}]})
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.spec = f"local:{self.server.server_port}/big/model"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def test_it_writes_up_without_its_thinking(self):
        with patch.dict(os.environ, {"http_proxy": "http://127.0.0.1:9", "all_proxy": "http://127.0.0.1:9"}):
            ok, text = watch._run_pickup_spec(record(), self.spec)
        self.assertTrue(ok, text)
        self.assertTrue(text.endswith("## What changed\nSam wrote back."))
        self.assertNotIn("hmm", text)
        path, body = self.posts[0]
        self.assertEqual((path, body["model"]), ("/v1/chat/completions", "big/model"))
        self.assertIn("Sam wrote back", body["messages"][0]["content"])
        self.assertEqual(len(self.posts), 1)          # a server that can't unload is left alone

    def test_a_model_it_woke_is_unloaded_again(self):
        self.status = "unloaded"
        self.assertTrue(watch._run_pickup_spec(record(), self.spec)[0])
        self.assertEqual(self.posts[-1], ("/models/unload", {"model": "big/model"}))

    def test_no_answer_and_bad_addresses_are_failures(self):
        self.reply = ""
        self.assertFalse(watch._run_pickup_spec(record(), self.spec)[0])
        for spec in ("local:1/x", "local:99999/x", "local:evil.example.com/x"):
            ok, text = watch._run_pickup_spec(record(), spec)
            self.assertFalse(ok)
            self.assertTrue(text)


if __name__ == "__main__":
    unittest.main()
