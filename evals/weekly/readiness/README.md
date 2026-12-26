# Sunday input brief

Run from the repository root with a local JSON file or pipe JSON to standard input.

```sh
node --import tsx evals/weekly/readiness/brief.ts evals/weekly/readiness/complete.json
roster=$(mktemp)
printf '%s\n' '["meal-1","meal-2","meal-3","meal-4","meal-5","meal-6","meal-7"]' > "$roster"
node --import tsx evals/weekly/readiness/brief.ts evals/weekly/readiness/complete.json --roster "$roster"
python3 -B evals/weekly/readiness/test_brief.py
python3 -B evals/weekly/readiness/test_roster.py
pnpm exec tsc -p evals/weekly/readiness
```

The command prints a report only. Exit 0 means the supplied fields are ready for a human comparison. Exit 1 means resolve the listed gaps first. It never saves preferences, creates a list for a retailer, checks availability or contacts a service. Pantry stock always remains unknown. No stock deduction is made.

## What to supply

- Copy `expectedEventIds` independently from the meal plan. Supply exactly one matching `events` entry per ID. With file or stdin input, pass `--roster path.json` to check against a separate copy of the plan. Use a nonempty JSON array of unique, trimmed meal IDs in any order. Missing and unexpected IDs stop the comparison even if the counts match. Without the separate roster, a meal omitted from both fields goes undetected. Neither mode verifies plan approval or freshness.
- For each event, confirm `packs` for all diners. Each row needs a staple ID and a whole pack quantity from 1 to 99. Combined quantities per staple must also fit that range. An explicit empty array confirms no packs for that event. A missing value leaves the question open.
- Supply household extras separately in `household`. Use an empty array when confirmed empty.
- Name the target `retailerId`. Each product choice identifies that retailer, staple and product. Supply `choices: []` if there are no confirmed choices.
- Record `source` as `explicit-confirmation` only when the person actually specified the intent. A fulfilled pick or stock observation alone leaves intent open. The checker trusts the supplied attribution.
- A `one-shop` choice applies only to a listed staple for this shop. A `standing` choice needs a substitution policy of `preferred_only` or `offer_equivalents`. Both scopes may coexist for the same staple. Neither is written back. If two staples use the same product after applying this shop’s overrides, resolve the conflict before comparing lists.

## Check a partial delivery

Use the same weekly file and separate roster for both commands. Generate an editable checklist in a fresh file.

```sh
delivery=$(mktemp)
node --import tsx evals/weekly/readiness/brief.ts week.json --roster roster.json --delivery-form > "$delivery"
echo "$delivery"
```

Check the prefilled quantities against what arrived. Set missing items to zero or remove them. For a split delivery, use a distinct `lineId` for each part. A repeated identical line counts once. Conflicting copies stop the review. Put extra needs in `newNeeds`, for example `[{"stapleId":"tea","quantity":1}]`. Set `confirmed` to `true` after checking every row.

```sh
node --import tsx evals/weekly/readiness/brief.ts week.json --roster roster.json --delivery "$delivery"
python3 -B evals/weekly/readiness/test_top_up.py
```

Each remaining line shows weekly packs minus received packs plus extra packs. An empty `topUp` means everything was covered. A new shop uses standing choices only. The comparison never infers stock, changes a preference or sends an order. If the weekly file changes, even just formatting, regenerate and recheck the form. Identical weekly files still need their own delivery confirmation each week.

To compare up to 32 full versions of the same delivery, supply each snapshot separately. The command checks the week and roster once. If they pass, it prints an array of independent reports in argument order and exits 1 if any version needs input.

```sh
node --import tsx evals/weekly/readiness/brief.ts week.json --roster roster.json --delivery-snapshot before.json --delivery-snapshot after.json
```

The [bounded model](top_up.json) follows split delivery, retry, conflict, repair, completion and extra needs. It tries each edit at most once per path. It does not simulate concurrent updates or a persistent delivery history.

## Frozen synthetic examples

| Input | Expected report | What to review |
| --- | --- | --- |
| [Complete](complete.json) | ready-for-comparison | Seven supplied events, including one explicitly empty meal. Both salt choices retain their scope. |
| [Partial](partial.json) | needs-input | Supply the retailer, rice quantity, second meal packs and seventh event. Confirm the scope and source of the second salt choice. |
| [Absent](absent.json) | needs-input | Supply the retailer, expected events, meal quantities, household extras and choices. |

The examples test the local contract only. Keep Sunday side by side and keep the existing Tesco workflow responsible for the sole real basket.
