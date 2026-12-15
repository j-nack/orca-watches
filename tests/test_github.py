"""Read-only GitHub watch source through the local gh CLI login."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
import sources as S


def issue(number, title="Fix login", state="open", labels=(), assignees=(), pull=False):
    return {
        "number": number, "title": title, "state": state, "html_url": f"https://github.com/acme/app/issues/{number}",
        "labels": [{"name": x} for x in labels], "assignees": [{"login": x} for x in assignees],
        **({"pull_request": {"url": "https://api.github.com/x"}} if pull else {}),
    }


def comment(cid, login, body, kind="User"):
    return {"id": cid, "body": body, "user": {"login": login, "type": kind}}


class FakeGitHub:
    def __init__(self):
        self.issue = issue(7, "Fix login", labels=["bug"], assignees=["me"], pull=True)
        self.pr = {"merged": False, "draft": False, "head": {"sha": "abc123"}, "requested_reviewers": [{"login": "alice"}]}
        self.comments = [comment(1, "me", "starting")]
        self.reviews = []
        self.review_comments = []
        self.checks = [{"id": 11, "name": "tests", "status": "in_progress", "conclusion": None}]
        self.statuses = []
        self.calls = []

    def __call__(self, path):
        self.calls.append(path)
        if path == "user":
            return {"login": "me"}
        if path == "repos/acme/app/issues/7":
            return self.issue
        if path == "repos/acme/app/pulls/7":
            return self.pr
        if path == "repos/acme/app/issues/7/comments?per_page=100":
            return self.comments
        if path == "repos/acme/app/pulls/7/reviews?per_page=100":
            return self.reviews
        if path == "repos/acme/app/pulls/7/comments?per_page=100":
            return self.review_comments
        if path == "repos/acme/app/commits/abc123/check-runs?per_page=100":
            return {"check_runs": self.checks}
        if path == "repos/acme/app/commits/abc123/status":
            return {"statuses": self.statuses}
        raise AssertionError(f"unexpected gh api path: {path}")


class GitHubSourceTests(unittest.TestCase):
    THREAD = {"repo": "acme/app", "issue": "7"}

    def test_snapshot_reads_issue_pr_reviews_comments_and_checks_read_only(self):
        fake = FakeGitHub()
        with patch.object(S, "gh_api", fake):
            src = S.GitHub(self.THREAD, {})
            snap = src.snapshot()
        self.assertEqual(snap["title"], "Fix login")
        self.assertEqual(snap["labels"], ["bug"])
        self.assertEqual(snap["reviewers"], ["alice"])
        self.assertEqual(snap["comments"][0]["text"], "starting")
        self.assertEqual(snap["checks"][0]["name"], "tests")
        self.assertTrue(all("-X" not in c and c.startswith("repos/") for c in fake.calls if c != "user"))
        # setup normalizes and rejects bad targets before any request.
        self.assertEqual(S.GitHub({"repo": "acme/app", "issue": "#7"}, {}).setup()["issue"], "7")
        for bad in ({"repo": "not-a-repo", "issue": "7"}, {"repo": "acme/app", "issue": "x"}):
            with self.assertRaises(S.SourceError):
                S.GitHub(bad, {}).setup()

    def test_comments_reviews_checks_and_status_changes_fire_but_own_and_bots_do_not(self):
        fake = FakeGitHub()
        with patch.object(S, "gh_api", fake):
            src = S.GitHub(self.THREAD, {})
            base = src.snapshot()
            fake.comments.append(comment(2, "me", "my own update"))
            fake.comments.append(comment(3, "dependabot", "bump", kind="Bot"))
            fake.comments.append(comment(4, "alice", "looks good"))
            fake.reviews.append({"id": 21, "body": "please add a test", "state": "CHANGES_REQUESTED", "user": {"login": "alice", "type": "User"}})
            fake.review_comments.append({"id": 31, "body": "rename this", "path": "app.py", "user": {"login": "alice", "type": "User"}})
            fake.issue["labels"].append({"name": "needs-test"})
            fake.issue["state"] = "closed"
            fake.pr["merged"] = True
            fake.checks[0] = {"id": 11, "name": "tests", "status": "completed", "conclusion": "success"}
            new = src.snapshot()
            lines = src.changes(base, new)
        joined = "\n".join(lines)
        self.assertIn("GitHub acme/app#7", joined)
        self.assertIn("New comment by alice", joined)
        self.assertIn("New review by alice: Changes Requested", joined)
        self.assertIn("New review comment by alice on app.py", joined)
        self.assertIn("Labels added: needs-test", joined)
        self.assertIn("State changed from open to closed", joined)
        self.assertIn("Pull request merged", joined)
        self.assertIn('Check "tests" completed: success', joined)
        self.assertNotIn("my own update", joined)
        self.assertNotIn("bump", joined)

    def test_rule_filters_and_include_own_include_bots(self):
        fake = FakeGitHub()
        with patch.object(S, "gh_api", fake):
            base = S.GitHub(self.THREAD, {}).snapshot()
            fake.comments.append(comment(2, "me", "own note"))
            fake.comments.append(comment(3, "dependabot", "bot note", kind="Bot"))
            fake.reviews.append({"id": 21, "body": "ship it", "state": "APPROVED", "user": {"login": "alice", "type": "User"}})
            fake.checks[0] = {"id": 11, "name": "tests", "status": "completed", "conclusion": "failure"}
            snapshot = S.GitHub(self.THREAD, {})
            new = snapshot.snapshot()
        only_checks = S.GitHub(self.THREAD, {"rule": "checks"})
        self.assertEqual(only_checks.changes(base, new), ['GitHub acme/app#7 "Fix login" (https://github.com/acme/app/issues/7):', 'Check "tests" completed: failure'])
        only_review = S.GitHub(self.THREAD, {"rule": "review"})
        with patch.object(S, "gh_api", fake):
            review_lines = only_review.changes(base, new)
        self.assertNotIn("New comment", "\n".join(review_lines))
        self.assertIn("New review by alice: Approved", "\n".join(review_lines))
        with patch.object(S, "gh_api", fake):
            own = S.GitHub(self.THREAD, {"rule": "comment", "include_own": True, "include_bots": True}).changes(base, new)
        joined = "\n".join(own)
        self.assertIn("own note", joined)
        self.assertIn("bot note", joined)

    def test_missing_gh_and_api_errors_are_source_errors(self):
        with patch.object(S, "gh_bin", return_value="/no/such/gh"):
            with self.assertRaises(S.SourceError) as e:
                S.GitHub({"repo": "acme/app", "issue": "7"}).snapshot()
        self.assertIn("not installed", str(e.exception))
        with patch.object(S, "gh_bin", return_value="/opt/homebrew/bin/gh"):
            with patch.object(S.subprocess, "run") as run:
                run.return_value.returncode = 1
                run.return_value.stderr = "not logged in"
                with self.assertRaises(S.SourceError) as e2:
                    S.GitHub({}).me()
        self.assertIn("could not read user", str(e2.exception).lower())


if __name__ == "__main__":
    unittest.main()
