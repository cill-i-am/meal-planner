import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import {
  check,
  report,
} from "../../../apps/api/src/features/households/groceries/grocery-brief.js";
import { GroceryInputs } from "../../../packages/household-api/src/grocery-review.js";

const EventIds = Schema.NonEmptyArray(
  Schema.String.pipe(Schema.check(Schema.isNonEmpty(), Schema.isTrimmed()))
);
const Input = Schema.Struct({
  ...GroceryInputs.fields,
  expectedEventIds: Schema.optionalKey(EventIds),
});

export const inspectInputs = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Input))(
    text.trim() || "{}",
    { errors: "all", onExcessProperty: "error" }
  ).pipe(
    Effect.match({
      onSuccess: check,
      onFailure: (error) => ({
        confirmed: undefined,
        nextQuestion:
          "Can you correct the indicated fields in the synthetic input?",
        brief: report(
          SchemaIssue.makeFormatterStandardSchemaV1()(error.issue).issues.map(
            (issue) =>
              `Correct missing or invalid input at ${issue.path?.join(".") || "document"}. See the input contract.`
          )
        ),
      }),
    })
  );

export const readiness = (text: string, rosterText?: string) =>
  Effect.gen(function* checkRoster() {
    const { brief, confirmed } = yield* inspectInputs(text);
    if (!confirmed || rosterText === undefined) {
      return { brief, confirmed };
    }
    const roster = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(EventIds)
    )(rosterText).pipe(
      Effect.mapError(
        () => "Supply a roster as a nonempty JSON array of trimmed meal IDs."
      )
    );
    const expected = new Set(roster);
    const supplied = new Set(confirmed.eventIds);
    const gaps: string[] = [];
    if (expected.size !== roster.length) {
      gaps.push("Remove duplicate events from the separate plan roster.");
    }
    for (const id of expected) {
      if (!supplied.has(id)) {
        gaps.push(
          `Confirm packs for missing meal ${id}, including an explicit empty list if none.`
        );
      }
    }
    for (const id of supplied) {
      if (!expected.has(id)) {
        gaps.push(
          `Check unexpected meal ${id} against the separate plan roster.`
        );
      }
    }
    return {
      brief: report(gaps, brief.supplied),
      confirmed: gaps.length ? undefined : confirmed,
    };
  });
