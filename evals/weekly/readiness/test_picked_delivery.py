"""One anonymous delivery. The picker lists product B for two different needs."""

import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from typing import Literal, get_args
import unittest

HERE = Path(__file__).resolve().parent
State = Literal["unconfirmed", "ask_a", "ask_b", "only_c", "a_and_c", "conflict"]
Edit = Literal["keep_a", "keep_b", "return_a", "retry", "contradict", "correct"]
MODEL: dict[State, dict[Edit, State]] = {
    "unconfirmed": {"keep_b": "ask_a", "keep_a": "ask_b"},
    "ask_a": {"keep_a": "only_c", "return_a": "a_and_c"},
    "ask_b": {"keep_b": "only_c"},
    "only_c": {"retry": "only_c", "contradict": "conflict"},
    "a_and_c": {"retry": "a_and_c"},
    "conflict": {"correct": "only_c"},
}


def paths():
    for first, second in [("keep_a", "keep_b"), ("keep_b", "keep_a"), ("keep_b", "return_a")]:
        yield first, second, "retry"
    yield "keep_b", "keep_a", "contradict", "correct", "retry"


def needs_input(state: State) -> bool:
    return state not in ("only_c", "a_and_c")


class PickedDelivery(unittest.TestCase):
    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        fixture = json.loads((HERE / "picked_delivery.json").read_text())
        self.rows = fixture["received"]
        self.file = root / "delivery.json"
        week, roster = root / "week.json", root / "roster.json"
        week.write_text(json.dumps(fixture["week"]))
        roster.write_text(json.dumps(fixture["week"]["expectedEventIds"]))
        self.command = ["node", "--import", "tsx", HERE / "brief.ts", week, "--roster", roster]
        self.form = self.call("--delivery-form")
        self.assertIs(self.form["confirmed"], False)

    def call(self, *args, blocked=False):
        result = subprocess.run([*self.command, *args], cwd=HERE.parents[2], input="",
                                capture_output=True, text=True, timeout=20)
        self.assertEqual(result.returncode, int(blocked), result.stdout + result.stderr)
        return json.loads(result.stdout)

    def observe(self, rows, state: State, *, confirmed=True):
        self.file.write_text(json.dumps(dict(self.form, confirmed=confirmed, received=rows)))
        result = self.call("--delivery", self.file, blocked=needs_input(state))
        self.check_result(state, result)

    def check_result(self, state: State, result: dict):
        self.assertEqual(result["pantryStock"], "unknown")
        if needs_input(state):
            self.assertEqual(result["status"], "needs-input")
            self.assertTrue({"topUp", "totalPacks", "received"}.isdisjoint(result))
            issue = " ".join(result["issues"])
            self.assertIn("order-b" if state == "ask_b" else "order-a", issue)
            if state != "conflict":
                self.assertIn("keep", issue)
                self.assertIn("B", issue)
            return
        expected = [("c", 1, "C", "preferred_only")]
        if state == "a_and_c":
            expected.append(("a", 2, "A", "preferred_only"))
        self.assertEqual(result["status"], "review-only")
        self.assertCountEqual([(x["stapleId"], x["packsNeeded"], x["choice"]["productId"],
                                x["substitutionPolicy"]) for x in result["topUp"]], expected)
        self.assertEqual(result["totalPacks"], sum(q for _, q, _, _ in expected))
        self.assertTrue(all(x["choice"]["_tag"] == "AvailabilityUnknown" for x in result["topUp"]))

    def test_receipt_paths(self):
        diagram = json.loads((HERE / "picked_delivery.model.json").read_text())
        self.assertEqual(diagram["initial"], "unconfirmed")
        self.assertEqual({k: v["on"] for k, v in diagram["states"].items()}, MODEL)
        states, edges = set(), set()
        snapshots, expected = [], []

        def capture(rows, state: State, prefix):
            path = self.file.with_name(f"delivery-{len(expected)}.json")
            path.write_text(json.dumps(dict(self.form, confirmed=True, received=rows)))
            snapshots.extend(["--delivery-snapshot", path])
            expected.append((prefix, state))

        a, b, _ = self.rows
        traces = list(paths())
        self.assertEqual(len(traces), 4)
        for trace in traces:
            rows = self.rows.copy()
            state: State = "unconfirmed"
            capture(rows, state, ())
            states.add(state)
            for i, event in enumerate(trace):
                with self.subTest(prefix=trace[:i + 1]):
                    if event in ("keep_a", "keep_b"):
                        rows.append(dict(a if event == "keep_a" else b, acceptedQuantity=2))
                    elif event in ("return_a", "contradict"):
                        rows.append(dict(a, acceptedQuantity=0))
                    elif event == "correct":
                        rows.pop()
                    else:
                        rows = list(reversed(rows + rows))
                    target = MODEL[state][event]
                    capture(rows, target, trace[:i + 1])
                    edges.add((state, event, target))
                    states.add(target)
                    state = target
        self.assertEqual(len(expected), 18)
        reports = self.call(*snapshots, blocked=any(needs_input(s) for _, s in expected))
        self.assertEqual(len(reports), len(expected))
        for (prefix, state), report in zip(expected, reports):
            with self.subTest(prefix=prefix, state=state):
                self.check_result(state, report)
        self.assertEqual(states, set(get_args(State)))
        self.assertEqual(edges, {(s, e, t) for s, moves in MODEL.items() for e, t in moves.items()})
        self.assertEqual({e for _, e, _ in edges}, set(get_args(Edit)))

    def test_no_receipt_confirmation_or_product_collapse(self):
        self.observe(self.rows, "unconfirmed", confirmed=False)
        a, b, c = self.rows
        self.observe([b, a, c, dict(b, acceptedQuantity=2), dict(a, acceptedQuantity=3)], "conflict")
        self.observe([a, dict(a, pickedProductId="D"), b, c], "conflict")
        self.observe([a, dict(b, lineId=a["lineId"]), c], "conflict")


if __name__ == "__main__":
    unittest.main()
