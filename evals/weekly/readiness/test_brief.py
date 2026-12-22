"""Exercise the local report through its only public entry point."""

import json
from pathlib import Path
import subprocess
import unittest

HERE = Path(__file__).resolve().parent


def fixture(name):
    return json.loads((HERE / f"{name}.json").read_text())


class Brief(unittest.TestCase):
    def run_brief(self, raw="", path=None, ready=False):
        result = subprocess.run(
            ["node", "--import", "tsx", str(HERE / "brief.ts"), *([str(path)] if path else [])],
            cwd=HERE.parents[2],
            input=raw,
            text=True,
            capture_output=True,
            timeout=20,
            check=False,
        )
        self.assertEqual(result.returncode, 0 if ready else 1, result.stdout + result.stderr)
        report = json.loads(result.stdout)
        self.assertEqual(set(report), {"status", "pantryStock", "issues", "supplied"})
        self.assertEqual(report["pantryStock"], "unknown")
        self.assertEqual(report["status"], "ready-for-comparison" if ready else "needs-input")
        self.assertEqual(bool(report["issues"]), not ready)
        return report

    def test_complete_and_retry(self):
        report = self.run_brief(path=HERE / "complete.json", ready=True)
        self.assertEqual(report, self.run_brief(json.dumps(fixture("complete")), ready=True))
        supplied = " ".join(report["supplied"])
        for value in ["meal-7 explicitly needs no packs", "2 packs of rice", "standing", "one-shop", "sku-17", "sku-28"]:
            self.assertIn(value, supplied)

    def test_product_conflict_uses_this_shops_choices(self):
        week = fixture("complete")
        standing, once = week["choices"]
        rice = dict(standing, stapleId="rice", productId=once["productId"])
        week["choices"].append(rice)
        report = self.run_brief(json.dumps(week))
        self.assertEqual(len(report["issues"]), 1)
        for detail in ("rice", "salt", once["productId"]):
            self.assertIn(detail, report["issues"][0])

        week["choices"].remove(once)
        self.run_brief(json.dumps(week), ready=True)

    def test_one_shop_conflict_names_only_competing_products(self):
        week = fixture("complete")
        standing, once = week["choices"]
        alternative = dict(once, productId="sku-45")
        week["choices"].append(alternative)
        issue, = self.run_brief(json.dumps(week))["issues"]
        for detail in ("one-shop", "salt", once["productId"], alternative["productId"]):
            self.assertIn(detail, issue)
        self.assertNotIn(standing["productId"], issue)

        week["choices"].extend([
            dict(once, source="fulfilled-pick", productId="sku-51"),
            dict(once, source="stock-observation", productId="sku-52"),
            dict(once, retailerId="elsewhere", productId="sku-53"),
        ])
        issues = self.run_brief(json.dumps(week))["issues"]
        self.assertEqual([item for item in issues if item.endswith("?")], [issue])
        for product, reason in [
            ("sku-51", "explicit confirmation"),
            ("sku-52", "explicit confirmation"),
            ("sku-53", "matching retailer"),
        ]:
            self.assertTrue(any(product in item and reason in item for item in issues), issues)

        week["choices"] = [standing, alternative]
        self.run_brief(json.dumps(week), ready=True)

    def test_standing_conflict_identifies_different_policies_for_one_product(self):
        week = fixture("complete")
        standing, once = week["choices"]
        week["choices"].append(dict(standing, substitutionPolicy="offer_equivalents"))
        issue, = self.run_brief(json.dumps(week))["issues"]
        for detail in ("standing", "salt", standing["productId"], "preferred_only", "offer_equivalents"):
            self.assertIn(detail, issue)
        self.assertNotIn(once["productId"], issue)

    def test_partial_names_each_gap(self):
        issues = " ".join(self.run_brief(path=HERE / "partial.json")["issues"])
        for value in ["retailerId", "meal-1 quantity", "meal-2", "meal-7", "one-shop or standing", "explicit confirmation"]:
            self.assertIn(value, issues)

    def test_absence_does_not_imply_empty_lists(self):
        absent = self.run_brief(path=HERE / "absent.json")
        self.assertEqual(absent, self.run_brief())
        self.assertEqual(absent["supplied"], [])
        self.assertEqual(len(absent["issues"]), 5)
        self.run_brief(path=HERE / "not-present.json")
        self.run_brief("{")

    def test_declared_empty_choices_and_household_are_valid(self):
        case = fixture("complete")
        case.update(choices=[], household=[])
        self.run_brief(json.dumps(case), ready=True)

    def test_invalid_inputs_fail_closed(self):
        for mutation in [
            lambda x: x["choices"][0].update(source="stock-observation"),
            lambda x: x["choices"][0].pop("substitutionPolicy"),
            lambda x: x["choices"][1].update(retailerId="elsewhere"),
            lambda x: x["choices"][1].update(stapleId="unlisted"),
            lambda x: x["choices"].append(x["choices"][0]),
            lambda x: x["events"].append(x["events"][0]),
            lambda x: x["events"][0]["packs"][0].update(quantity=0),
            lambda x: x["events"][0]["packs"][0].update(quantity=1.5),
            lambda x: x["events"][0]["packs"][0].update(quantity=99),
            lambda x: x.update(pantryStock=0),
            lambda x: x.update(action="shop"),
        ]:
            case = fixture("complete")
            mutation(case)
            with self.subTest(case=case):
                self.run_brief(json.dumps(case))


if __name__ == "__main__":
    unittest.main()
