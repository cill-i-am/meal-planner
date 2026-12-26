"""Replay edits to an offline delivery form through the weekly brief CLI."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from typing import Iterator, Literal, TypedDict, get_args
import unittest

HERE = Path(__file__).resolve().parent
State = Literal["draft", "partial", "blocked", "covered", "extra"]
Event = Literal["split", "retry", "conflict", "repair", "finish", "add"]
TRANSITIONS: dict[State, dict[Event, State]] = {
    "draft": {"split": "partial"},
    "partial": {"retry": "partial", "conflict": "blocked", "finish": "covered"},
    "blocked": {"repair": "partial"},
    "covered": {"add": "extra"},
    "extra": {},
}


def paths(state: State = "draft", trace: tuple[Event, ...] = ()) -> Iterator[tuple[Event, ...]]:
    """Take each edit at most once, including retries before or after a repair."""
    if state == "extra":
        yield trace
    for event, target in TRANSITIONS[state].items():
        if event not in trace:
            yield from paths(target, (*trace, event))


class Need(TypedDict):
    stapleId: str
    quantity: int


class Received(Need):
    lineId: str


class Form(TypedDict):
    confirmed: bool
    retailerId: str
    inputSha256: str
    received: list[Received]
    newNeeds: list[Need]


def edit(form: Form, event: Event) -> None:
    lines = form["received"]
    if event == "split":
        form["confirmed"] = True
        # Two distinct deliveries of equal size. Salt was omitted entirely.
        lines[:] = [Received(lineId=key, stapleId="rice", quantity=2) for key in ("a", "b")]
    elif event == "retry":
        lines.append(lines[0].copy())
    elif event == "conflict":
        # Even with a retry the raw total is below nine. Only the ID conflicts.
        lines.append(Received(lineId="a", stapleId="rice", quantity=1))
    elif event == "repair":
        lines.pop()
    elif event == "finish":
        lines.append(Received(lineId="c", stapleId="rice", quantity=5))
        lines.append(Received(lineId="d", stapleId="salt", quantity=1))
    elif event == "add":
        form["newNeeds"].append(Need(stapleId="salt", quantity=2))


class TopUp(unittest.TestCase):
    def brief(self, roster: Path, *flags, code=0, week=HERE / "complete.json"):
        result = subprocess.run(
            ["node", "--import", "tsx", HERE / "brief.ts", week,
             "--roster", roster, *flags],
            cwd=HERE.parents[2], input="", text=True, capture_output=True, timeout=20,
        )
        self.assertEqual(result.returncode, code, result.stdout + result.stderr)
        return json.loads(result.stdout)

    def check_result(self, state: State, report: dict):
        if state == "blocked":
            self.assertEqual(report["status"], "needs-input")
            self.assertIn("line a", report["issues"][0])
            self.assertNotIn("topUp", report)
            self.assertNotIn("totalPacks", report)
            return
        self.assertEqual(report["status"], "review-only")
        self.assertEqual(report["pantryStock"], "unknown")
        standing = ("AvailabilityUnknown", "sku-17", "preferred_only")
        expected = {
            "partial": [("rice", 5, "NoPreference", None, None), ("salt", 1, *standing)],
            "covered": [],
            "extra": [("salt", 2, *standing)],
        }[state]
        self.assertEqual(report["totalPacks"], sum(line[1] for line in expected))
        self.assertCountEqual([
            (line["stapleId"], line["packsNeeded"], line["choice"]["_tag"],
             line["choice"].get("productId"), line["substitutionPolicy"])
            for line in report["topUp"]
        ], expected)

    def test_confirmation_and_plan_must_match(self):
        with TemporaryDirectory() as directory:
            roster = Path(directory) / "roster.json"
            ids = [f"meal-{i}" for i in range(1, 8)]
            roster.write_text(json.dumps(ids))
            delivery = Path(directory) / "delivery.json"
            form = self.brief(roster, "--delivery-form")
            confirmed = dict(form, confirmed=True)
            changed = Path(directory) / "changed.json"
            week = json.loads((HERE / "complete.json").read_text())
            week["events"][0]["packs"][0]["quantity"] += 1
            changed.write_text(json.dumps(week))

            def blocked(data, reason, **options):
                delivery.write_text(json.dumps(data))
                report = self.brief(roster, "--delivery", delivery, code=1, **options)
                self.assertEqual(report["status"], "needs-input")
                self.assertIn(reason, " ".join(report["issues"]))
                self.assertNotIn("topUp", report)

            blocked(form, "confirmed")
            blocked(dict(confirmed, retailerId="other"), "retailer")
            blocked(confirmed, "weekly input", week=changed)
            blocked(dict(confirmed, stock=5), "stock")
            row = Received(lineId="box", stapleId="rice", quantity=10)
            blocked(dict(confirmed, received=[row]), "exceed")
            blocked(dict(confirmed, received=[dict(row, quantity=0.5)]), "quantity")
            roster.write_text(json.dumps([*ids[:-1], "another-meal"]))
            blocked(confirmed, "meal-7")
            roster.write_text(json.dumps(ids))
            self.assertEqual(self.brief(roster, "--delivery", delivery)["topUp"], [])

    def test_standing_products_may_collide_after_a_one_shop_swap(self):
        with TemporaryDirectory() as directory:
            week = json.loads((HERE / "complete.json").read_text())
            week["choices"].append(dict(week["choices"][0], stapleId="rice"))
            path = Path(directory) / "week.json"
            path.write_text(json.dumps(week))
            roster = Path(directory) / "roster.json"
            roster.write_text(json.dumps(week["expectedEventIds"]))
            form = self.brief(roster, "--delivery-form", week=path)
            delivery = Path(directory) / "delivery.json"
            delivery.write_text(json.dumps(dict(form, confirmed=True, received=[])))
            report = self.brief(roster, "--delivery", delivery, week=path, code=1)
            self.assertNotIn("topUp", report)
            for detail in ("rice", "salt", "sku-17"):
                self.assertIn(detail, report["issues"][0])

    def test_snapshot_bounds_and_recovery(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            roster = root / "roster.json"
            ids = [f"meal-{i}" for i in range(1, 8)]
            roster.write_text(json.dumps(ids))
            good = root / "confirmed.json"
            good.write_text(json.dumps(dict(self.brief(roster, "--delivery-form"), confirmed=True)))
            bad = root / "broken.json"
            bad.write_text("{")
            flag = "--delivery-snapshot"
            reports = self.brief(roster, flag, bad, *([flag, good] * 31), code=1)
            self.assertEqual(len(reports), 32)
            self.assertEqual(reports[0]["status"], "needs-input")
            self.assertNotIn("topUp", reports[0])
            self.assertEqual(reports[1], self.brief(roster, "--delivery", good))
            self.assertTrue(all(report == reports[1] for report in reports[1:]))
            for args in [[flag, good] * 33, [flag, good, "--delivery", good],
                         [flag, good, "--delivery-form"], ["--delivery", good] * 2]:
                stopped = self.brief(roster, *args, code=1)
                self.assertEqual(stopped["status"], "needs-input")
                self.assertNotIn("topUp", stopped)
            roster.write_text(json.dumps([*ids[:-1], "another-meal"]))
            stopped = self.brief(roster, flag, good, code=1)
            self.assertIn("meal-7", " ".join(stopped["issues"]))
            self.assertNotIn("topUp", stopped)

    def test_delivery_paths(self):
        states, events = set(), set()
        traces = list(paths())
        self.assertEqual(len(traces), 5)
        self.assertEqual(sum(map(len, traces)), 24)
        for trace in traces:
            with self.subTest(trace=trace), TemporaryDirectory() as directory:
                roster = Path(directory) / "roster.json"
                roster.write_text(json.dumps([f"meal-{i}" for i in range(1, 8)]))
                form: Form = self.brief(roster, "--delivery-form")
                self.assertIs(form["confirmed"], False)
                self.assertEqual(form["retailerId"], "market")
                self.assertEqual(form["newNeeds"], [])
                self.assertCountEqual([(r["stapleId"], r["quantity"]) for r in form["received"]],
                                      [("rice", 9), ("salt", 1)])
                state: State = "draft"
                states.add(state)
                snapshots, expected = [], []
                for index, event in enumerate(trace):
                    edit(form, event)
                    delivery = Path(directory) / f"delivery-{index}.json"
                    delivery.write_text(json.dumps(form))
                    snapshots.extend(["--delivery-snapshot", delivery])
                    state = TRANSITIONS[state][event]
                    expected.append(state)
                    states.add(state)
                    events.add(event)
                reports = self.brief(roster, *snapshots, code=int("blocked" in expected))
                self.assertEqual(len(reports), len(trace))
                for event, state, report in zip(trace, expected, reports):
                    with self.subTest(event=event, state=state):
                        self.check_result(state, report)
        self.assertEqual(states, set(get_args(State)))
        self.assertEqual(events, set(get_args(Event)))


if __name__ == "__main__":
    unittest.main()
