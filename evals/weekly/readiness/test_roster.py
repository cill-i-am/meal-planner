"""Check the standalone report against a separately supplied weekly plan."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import unittest

HERE = Path(__file__).resolve().parent
ROSTER = ["meal-1", "meal-2", "meal-3", "meal-4", "meal-5", "meal-6", "meal-7"]


class Roster(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.roster = Path(directory.name) / "roster.json"
        self.roster.write_text(json.dumps(ROSTER))
        self.week = json.loads((HERE / "complete.json").read_text())

    def run_brief(self, *, ready=False, stdin=False):
        args = ["node", "--import", "tsx", HERE / "brief.ts"]
        if not stdin:
            week = self.roster.with_name("week.json")
            week.write_text(json.dumps(self.week))
            args.append(week)
        result = subprocess.run(
            [*args, "--roster", self.roster],
            cwd=HERE.parents[2],
            input=json.dumps(self.week) if stdin else "",
            text=True,
            capture_output=True,
            timeout=20,
        )
        self.assertEqual(result.returncode, 0 if ready else 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(set(report), {"status", "pantryStock", "issues", "supplied"})
        self.assertEqual(report["status"], "ready-for-comparison" if ready else "needs-input")
        self.assertEqual(report["pantryStock"], "unknown")
        return report

    def test_omitted_from_both_then_confirmed_empty(self):
        self.week["expectedEventIds"].remove("meal-7")
        empty = self.week["events"].pop()
        self.assertIn("meal-7", " ".join(self.run_brief()["issues"]))
        self.week["expectedEventIds"].append("meal-7")
        self.week["events"].append(empty)
        self.roster.write_text(json.dumps(ROSTER[::-1]))
        self.assertEqual(self.run_brief(ready=True), self.run_brief(ready=True, stdin=True))

    def test_wrong_slot_names_both_meals(self):
        self.week["expectedEventIds"][1] = "other-meal"
        self.week["events"][1]["eventId"] = "other-meal"
        issues = " ".join(self.run_brief()["issues"])
        self.assertIn("meal-2", issues)
        self.assertIn("other-meal", issues)

    def test_invalid_or_unreadable_roster_does_not_fall_back(self):
        for raw in ("{", "[]", '[" "]', json.dumps([*ROSTER, "meal-7"]), None):
            with self.subTest(raw=raw):
                if raw is None:
                    self.roster.unlink()
                else:
                    self.roster.write_text(raw)
                self.assertIn("roster", " ".join(self.run_brief()["issues"]))


if __name__ == "__main__":
    unittest.main()
