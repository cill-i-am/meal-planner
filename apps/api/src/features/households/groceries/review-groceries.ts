import type {
  GroceryLine,
  GroceryPreference,
  GroceryReviewPayload,
  GroceryReviewResponse,
  HouseholdOrganizationId,
  MealPlan,
} from "@meal-planner/household-api";
import { Effect } from "effect";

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

    const events = new Set(
      plan.active.cookEvents.map(({ eventId }) => eventId)
    );
    const dates = new Set<string>();
    for (const { requirement, resolution } of plan.active.coverage) {
      dates.add(requirement.date);
      if (resolution._tag === "Gap" || resolution._tag === "Flexible") {
        return stop(["Confirm the open meals for this week first."]);
      }
      if (resolution._tag === "MealOption") {
        events.add(resolution.eventId);
      }
    }
    const first = Date.parse(plan.request.startDate);
    for (let day = 0; day < 7; day += 1) {
      if (
        !dates.has(
          new Date(first + day * 86_400_000).toISOString().slice(0, 10)
        )
      ) {
        return stop(["Confirm meal coverage for all seven days first."]);
      }
    }

    const { delivery, ...weekly } = payload;
    const prepared = prepareWeek({ ...weekly, expectedEventIds: [...events] });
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
    const source = { organizationId, planId: plan.planId, weekly };
    const fingerprint = yield* digest.sha256(
      yield* encoding.encode(
        preferences.length ? { ...source, preferences } : source
      )
    );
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

    return yield* reconcileDelivery(confirmed, fingerprint, delivery).pipe(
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
