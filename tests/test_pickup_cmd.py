"""The write-up command for Antigravity: agy takes --model, not -m."""
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import watch


class PickupCommandTests(unittest.TestCase):
    def run_pickup(self, found):
        seen = {}

        def fake_run(cmd, **kw):
            seen["cmd"] = cmd
            return subprocess.CompletedProcess(cmd, 0, stdout="a note", stderr="")

        w = {"cwd": "/nonexistent", "status": "delivered", "source": "command", "what": "x", "changes": ["c"]}
        with patch.object(watch, "_find_cli", side_effect=lambda n: found.get(n, "")), \
                patch.object(watch.subprocess, "run", side_effect=fake_run), \
                patch.object(watch, "pickup_prompt", return_value="PROMPT"):
            ok, text = watch._pickup_other_cli(w, "antigravity", "gemini-4-hydrogen")
        return ok, text, seen.get("cmd")

    def test_agy_gets_model_flag(self):
        ok, _, cmd = self.run_pickup({"agy": "/bin/agy"})
        self.assertTrue(ok)
        self.assertIn("--model", cmd)
        self.assertEqual(cmd[cmd.index("--model") + 1], "gemini-4-hydrogen")
        self.assertNotIn("-m", cmd)

    def test_no_agy_means_no_command(self):
        ok, text, cmd = self.run_pickup({"gemini": "/bin/gemini"})
        self.assertFalse(ok)
        self.assertIsNone(cmd)
        self.assertIn("agy", text)


if __name__ == "__main__":
    unittest.main()
