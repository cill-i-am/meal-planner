import type {
  GroceryLine,
  GroceryPacks,
  GroceryPreference,
  GroceryReviewPayload,
  GroceryReviewResponse,
  HouseholdOrganizationId,
  MealPlan,
  MealPlanApproved,
  MealPlanOptionRef,
} from "@meal-planner/household-api";
import { Effect, Order, Result } from "effect";

import {
  HouseholdCanonicalEncoding,
  HouseholdDigest,
} from "../shared-kernel/authority-services.js";
import { finishWeek, prepareWeek } from "./grocery-brief.js";
import type { ConfirmedWeek } from "./grocery-brief.js";
import type {
  GroceryPreferenceQuery,
  GroceryPersistenceFailure,
} from "./grocery-preferences.contract.js";
import { deliveryForm, reconcileDelivery } from "./top-up.js";

const unknowns = {
  availability: "unknown",
  pantryStock: "unknown",
} satisfies Pick<GroceryReviewResponse, "availability" | "pantryStock">;

const stop = (issues: readonly string[]) =>
  ({
    ...unknowns,
    status: "needs-input",
    issues,
  }) satisfies GroceryReviewResponse;

const outsidePreview = (retailer: string, count: number) =>
  retailer === "tesco" && count > 48;

const tooManyLines = stop([
  "Tesco preview supports at most 48 distinct staples. Review the list before handing it off.",
]);

const orderedPacks = (packs: typeof GroceryPacks.Type) =>
  packs.toSorted(
    (a, b) =>
      Order.String(a.stapleId, b.stapleId) ||
      Order.Number(a.quantity ?? 0, b.quantity ?? 0)
  );

const orderedWeek = (week: Omit<GroceryReviewPayload, "delivery">) => ({
  ...week,
  ...(week.events && {
    events: week.events
      .map((event) =>
        event.packs ? { ...event, packs: orderedPacks(event.packs) } : event
      )
      .toSorted(Order.Struct({ eventId: Order.String })),
  }),
  ...(week.household && { household: orderedPacks(week.household) }),
  ...(week.choices && {
    choices: week.choices.toSorted(
      (a, b) =>
        Order.String(a.stapleId, b.stapleId) ||
        Order.String(a.scope ?? "", b.scope ?? "")
    ),
  }),
});

const optionKey = ({ kind, optionId, optionVersion }: MealPlanOptionRef) =>
  JSON.stringify([kind, optionId, optionVersion]);

const mealRoster = (plan: MealPlanApproved) => {
  const labels = new Map(
    plan.active.pins.contentSnapshots.map((option) => [
      optionKey(option),
      option.label,
    ])
  );
  const events = new Map<string, string>();
  const mealLabel = (
    eventId: string,
    date: string,
    option: MealPlanOptionRef
  ) => {
    const label = labels.get(optionKey(option));
    return `${label ? `“${label}”` : "the meal"} on ${date} (${eventId})`;
  };
  for (const { eventId, date, option } of plan.active.cookEvents) {
    events.set(eventId, `cooking ${mealLabel(eventId, date, option)}`);
  }
  const dates = new Set<string>();
  for (const { requirement, resolution } of plan.active.coverage) {
    dates.add(requirement.date);
    if (resolution._tag === "Gap" || resolution._tag === "Flexible") {
      return Result.fail("Confirm the open meals for this week first.");
    }
    if (resolution._tag === "MealOption" && !events.has(resolution.eventId)) {
      events.set(
        resolution.eventId,
        mealLabel(resolution.eventId, requirement.date, resolution.option)
      );
    }
  }
  const first = Date.parse(plan.request.startDate);
  for (let day = 0; day < 7; day += 1) {
    if (
      !dates.has(new Date(first + day * 86_400_000).toISOString().slice(0, 10))
    ) {
      return Result.fail("Confirm meal coverage for all seven days first.");
    }
  }
  return Result.succeed(events);
};

const reviewLine = (
  week: ConfirmedWeek,
  id: GroceryLine["lineId"],
  amount: number,
  shop: "weekly" | "top-up"
) => {
  const preference = week.standing.get(id);
  const override = shop === "weekly" ? week.overrides.get(id) : undefined;
  const line = {
    lineId: id,
    label: id.replaceAll("-", " "),
    quantity: { amount, unit: "pack" },
  } satisfies Omit<GroceryLine, "choice">;
  if (override) {
    return {
      ...line,
      choice: {
        _tag: "ShopOverride",
        productId: override,
        substitutionPolicy: preference?.substitutionPolicy ?? null,
      },
    } satisfies GroceryLine;
  }
  if (preference) {
    return {
      ...line,
      choice: {
        _tag: "Preferred",
        productId: preference.preferredProductId,
        substitutionPolicy: preference.substitutionPolicy,
      },
    } satisfies GroceryLine;
  }
  return { ...line, choice: { _tag: "Unresolved" } } satisfies GroceryLine;
};

export const reviewGroceries = Effect.fn("reviewGroceries")(
  function* reviewGroceries(
    organizationId: HouseholdOrganizationId,
    plan: MealPlan,
    payload: GroceryReviewPayload,
    readSaved: (
      query: GroceryPreferenceQuery
    ) => Effect.Effect<readonly GroceryPreference[], GroceryPersistenceFailure>
  ) {
    if (plan._tag !== "Approved" || plan.request.weeks !== 1) {
      return stop(["Select one approved week before reviewing groceries."]);
    }

    const roster = mealRoster(plan);
    if (Result.isFailure(roster)) {
      return stop([roster.failure]);
    }
    const events = roster.success;

    const { delivery, ...weekly } = payload;
    const prepared = prepareWeek(
      { ...weekly, expectedEventIds: [...events.keys()] },
      events
    );
    if (prepared.issues.length || !weekly.retailerId) {
      return stop(prepared.issues);
    }
    const requested = new Set(prepared.totals.keys());
    for (const { stapleId } of delivery?.newNeeds ?? []) {
      requested.add(stapleId);
    }
    const saved =
      requested.size > 0
        ? yield* readSaved({
            retailerId: weekly.retailerId,
            stapleIds: [...requested],
          })
        : [];
    const { brief, confirmed } = finishWeek(prepared, saved);
    if (!confirmed) {
      return stop(brief.issues);
    }
    const encoding = yield* HouseholdCanonicalEncoding;
    const digest = yield* HouseholdDigest;
    const preferences = saved.filter(({ stapleId }) =>
      prepared.totals.has(stapleId)
    );
    const fingerprintFor = (input: typeof weekly) => {
      const source = { organizationId, planId: plan.planId, weekly: input };
      return encoding
        .encode(preferences.length ? { ...source, preferences } : source)
        .pipe(Effect.flatMap(digest.sha256));
    };
    const fingerprint = yield* fingerprintFor(orderedWeek(weekly));
    const common = { ...unknowns, retailerId: confirmed.retailerId };
    if (!delivery) {
      if (outsidePreview(confirmed.retailerId, confirmed.review.length)) {
        return tooManyLines;
      }
      const lines = confirmed.review.map(({ stapleId, confirmedPacks }) =>
        reviewLine(confirmed, stapleId, confirmedPacks, "weekly")
      );
      return {
        ...common,
        status: "review-only",
        shop: "weekly",
        lines,
        totalPacks: lines.reduce((sum, line) => sum + line.quantity.amount, 0),
        deliveryForm: deliveryForm(confirmed, fingerprint),
      } satisfies GroceryReviewResponse;
    }

    const currentOrLegacyFingerprint =
      delivery.inputSha256 === fingerprint
        ? fingerprint
        : yield* fingerprintFor(weekly);
    return yield* reconcileDelivery(
      confirmed,
      currentOrLegacyFingerprint,
      delivery
    ).pipe(
      Effect.match({
        onFailure: (message) => stop([message]),
        onSuccess: ({ totalPacks, topUp }) =>
          outsidePreview(confirmed.retailerId, topUp.length)
            ? tooManyLines
            : ({
                ...common,
                status: "review-only",
                shop: "top-up",
                lines: topUp.map(({ stapleId, packsNeeded }) =>
                  reviewLine(confirmed, stapleId, packsNeeded, "top-up")
                ),
                totalPacks,
              } satisfies GroceryReviewResponse),
      })
    );
  }
);
