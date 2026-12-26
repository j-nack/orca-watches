"""Closed-session write-ups run only on agents this plugin can hold to read-only."""
import os
import tempfile
import unittest
from unittest.mock import patch

os.environ.setdefault("WATCH_HOME", tempfile.mkdtemp())
import sys  # noqa: E402
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "engine"))
import watch  # noqa: E402


class PickupCommandTests(unittest.TestCase):
    def run_on(self, exe):
        done = type("R", (), {"returncode": 0, "stdout": "ok", "stderr": ""})()
        with patch.object(watch, "_find_cli", return_value=exe), \
                patch.object(watch.subprocess, "run", return_value=done) as run:
            return run, watch._run_pickup_spec({"id": "c0ffee01", "cwd": "/", "what": "x", "source": "gmail"}, "codex:gpt-x")

    def test_codex_runs_in_its_read_only_sandbox(self):
        run, (ok, _) = self.run_on("/bin/codex")
        cmd = run.call_args.args[0]
        self.assertTrue(ok)
        self.assertEqual(cmd[cmd.index("--sandbox") + 1], "read-only")
        self.assertEqual(cmd[cmd.index("-m") + 1], "gpt-x")

    def test_no_codex_means_no_command(self):
        run, (ok, _) = self.run_on("")
        self.assertFalse(ok)
        run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
