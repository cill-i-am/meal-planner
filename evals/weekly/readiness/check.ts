import { Effect, Schema, SchemaIssue } from "effect";

import {
  GroceryPreference,
  resolveGroceryChoice,
} from "../../../apps/api/src/features/households/groceries/grocery-preferences.model.js";

const key = Schema.String.pipe(
  Schema.check(Schema.isNonEmpty(), Schema.isTrimmed())
);
const { retailerId, stapleId, preferredProductId, substitutionPolicy } =
  GroceryPreference.fields;
type StapleId = typeof stapleId.Type;
type ProductId = typeof preferredProductId.Type;
const packs = Schema.Array(
  Schema.Struct({
    stapleId,
    quantity: Schema.optionalKey(
      Schema.Int.pipe(
        Schema.check(Schema.isBetween({ minimum: 1, maximum: 99 }))
      )
    ),
  })
);
const EventIds = Schema.NonEmptyArray(key);
const Input = Schema.Struct({
  retailerId: Schema.optionalKey(retailerId),
  expectedEventIds: Schema.optionalKey(EventIds),
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ eventId: key, packs: Schema.optionalKey(packs) })
    )
  ),
  household: Schema.optionalKey(packs),
  choices: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        retailerId: Schema.optionalKey(retailerId),
        stapleId,
        productId: preferredProductId,
        scope: Schema.optionalKey(Schema.Literals(["one-shop", "standing"])),
        source: Schema.optionalKey(
          Schema.Literals([
            "explicit-confirmation",
            "fulfilled-pick",
            "stock-observation",
          ])
        ),
        substitutionPolicy: Schema.optionalKey(substitutionPolicy),
      })
    )
  ),
});

const report = (
  issues: readonly string[],
  supplied: readonly string[] = []
) => ({
  status: issues.length ? "needs-input" : "ready-for-comparison",
  pantryStock: "unknown",
  supplied,
  issues,
});

interface Notes {
  issues: string[];
  supplied: string[];
}
const checkMeals = (input: typeof Input.Type, { issues, supplied }: Notes) => {
  const expected = new Set(input.expectedEventIds);
  if (
    input.expectedEventIds &&
    expected.size !== input.expectedEventIds.length
  ) {
    issues.push("Remove duplicate expectedEventIds.");
  }
  const totals = new Map<StapleId, number>();
  const record = (label: string, rows: typeof packs.Type) => {
    if (!rows.length) {
      supplied.push(`${label} explicitly needs no packs.`);
    }
    for (const row of rows) {
      if (row.quantity === undefined) {
        issues.push(`Supply ${label} quantity for ${row.stapleId} in packs.`);
        continue;
      }
      supplied.push(
        `${label} confirms ${row.quantity} pack${row.quantity === 1 ? "" : "s"} of ${row.stapleId}.`
      );
      totals.set(row.stapleId, (totals.get(row.stapleId) ?? 0) + row.quantity);
    }
  };
  const seen = new Set<string>();
  for (const event of input.events ?? []) {
    if (seen.has(event.eventId)) {
      issues.push(`Duplicate event ${event.eventId}.`);
    }
    seen.add(event.eventId);
    if (input.expectedEventIds && !expected.has(event.eventId)) {
      issues.push(`Event ${event.eventId} is outside the supplied plan.`);
    }
    if (event.packs) {
      record(event.eventId, event.packs);
    } else {
      issues.push(
        `Confirm packs for ${event.eventId}, including an explicit empty array if none.`
      );
    }
  }
  for (const id of expected) {
    if (!seen.has(id)) {
      issues.push(`Supply the missing meal event ${id} and its packs.`);
    }
  }
  if (input.household) {
    record("Household", input.household);
  }
  for (const [id, count] of totals) {
    if (count > 99) {
      issues.push(`Review ${id}. Combined packs exceed 99.`);
    }
  }
  return totals;
};
const checkRepeatedChoices = (input: typeof Input.Type, issues: string[]) => {
  const confirmed = (input.choices ?? []).filter(
    (choice) =>
      choice.source === "explicit-confirmation" &&
      choice.retailerId !== undefined &&
      choice.retailerId === input.retailerId
  );
  const groups = Map.groupBy(confirmed, (choice) =>
    [choice.stapleId, choice.scope].join("/")
  );
  for (const choices of groups.values()) {
    const first = choices.at(0);
    if (!first?.scope || choices.length < 2) {
      continue;
    }
    const options = new Set(
      choices.map(({ productId, substitutionPolicy: policy }) =>
        policy ? `${productId} (${policy})` : productId
      )
    );
    const products = new Intl.ListFormat("en", { type: "disjunction" }).format(
      options
    );
    issues.push(
      options.size === 1
        ? `Keep a single ${first.scope} entry for ${first.stapleId} using ${products}.`
        : `Which ${first.scope} choice should apply to ${first.stapleId}, ${products}?`
    );
  }
};

const checkChoices = (
  input: typeof Input.Type,
  totals: ReadonlyMap<StapleId, number>,
  { issues, supplied }: Notes
) => {
  const standing = new Map<StapleId, GroceryPreference>();
  const overrides = new Map<StapleId, ProductId>();
  for (const choice of input.choices ?? []) {
    const id = choice.stapleId;
    if (
      !choice.retailerId ||
      (input.retailerId && choice.retailerId !== input.retailerId)
    ) {
      issues.push(
        `Confirm the matching retailer for ${id} (${choice.productId}).`
      );
    }
    if (!choice.scope) {
      issues.push(
        `Specify one-shop or standing intent for ${id} (${choice.productId}).`
      );
    }
    if (choice.source !== "explicit-confirmation") {
      issues.push(
        `Supply explicit confirmation for ${id} (${choice.productId}). A pick or stock observation cannot establish intent.`
      );
    }
    if (choice.scope === "standing") {
      if (!choice.substitutionPolicy) {
        issues.push(
          `Supply the standing substitution policy for ${id} (${choice.productId}).`
        );
      } else if (choice.retailerId) {
        standing.set(id, {
          retailerId: choice.retailerId,
          stapleId: id,
          preferredProductId: choice.productId,
          substitutionPolicy: choice.substitutionPolicy,
        });
      }
    } else if (choice.scope === "one-shop") {
      if (choice.substitutionPolicy) {
        issues.push(
          `Remove the standing policy from the one-shop choice for ${id} (${choice.productId}).`
        );
      }
      if (!totals.has(id)) {
        issues.push(`Confirm packs for the one-shop choice ${id}.`);
      }
      overrides.set(id, choice.productId);
    }
    supplied.push(
      [
        id,
        choice.productId,
        choice.retailerId ?? "retailer missing",
        choice.scope ?? "scope missing",
        choice.source ?? "source missing",
        choice.substitutionPolicy,
      ]
        .filter(Boolean)
        .join(" / ")
    );
  }
  checkRepeatedChoices(input, issues);
  return { standing, overrides };
};

const reviewChoices = (
  retailer: typeof retailerId.Type,
  totals: ReadonlyMap<StapleId, number>,
  { standing, overrides }: ReturnType<typeof checkChoices>,
  issues: string[]
) => {
  const products = new Map<ProductId, StapleId>();
  const review = [];
  for (const [id, confirmedPacks] of totals) {
    const usual = { stapleId: id, retailerId: retailer, availability: [] };
    const preference = standing.get(id);
    const overrideProductId = overrides.get(id);
    const current = overrideProductId ? { ...usual, overrideProductId } : usual;
    const thisShop = resolveGroceryChoice(current, preference);
    if ("productId" in thisShop) {
      const other = products.get(thisShop.productId);
      if (other) {
        issues.push(
          `Confirm which staple should use ${thisShop.productId} this week. Both ${other} and ${id} list it.`
        );
      }
      products.set(thisShop.productId, id);
    }
    review.push({
      stapleId: id,
      confirmedPacks,
      thisShop,
      nextShopIfNeeded: resolveGroceryChoice(usual, preference),
    });
  }
  return review;
};

const check = (input: typeof Input.Type) => {
  const issues: string[] = [];
  const supplied: string[] = [];
  if (input.retailerId) {
    supplied.push(`Retailer ${input.retailerId}.`);
  } else {
    issues.push("Supply retailerId.");
  }
  if (!input.expectedEventIds) {
    issues.push("Supply expectedEventIds from the meal plan.");
  }
  if (!input.events) {
    issues.push("Supply events with confirmed pack quantities.");
  }
  if (!input.household) {
    issues.push("Supply household packs or confirm an empty array.");
  }
  if (!input.choices) {
    issues.push("Supply choices or confirm an empty array.");
  }
  const notes = { issues, supplied };
  const totals = checkMeals(input, notes);
  const choices = checkChoices(input, totals, notes);
  const review =
    input.retailerId && !issues.length
      ? reviewChoices(input.retailerId, totals, choices, issues)
      : undefined;
  const brief = report(issues, supplied);
  if (
    issues.length ||
    !input.retailerId ||
    !review ||
    !input.expectedEventIds
  ) {
    return {
      brief,
      confirmed: undefined,
      nextQuestion: input.retailerId
        ? `Can you clarify this input? ${issues.at(0)}`
        : "Which retailer should this week's comparison use?",
    };
  }
  return {
    brief,
    nextQuestion: undefined,
    confirmed: {
      eventIds: input.expectedEventIds,
      retailerId: input.retailerId,
      review,
      standing: choices.standing,
    },
  };
};

export type ConfirmedWeek = NonNullable<ReturnType<typeof check>["confirmed"]>;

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
