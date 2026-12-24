import type {
  GroceryDelivery,
  GroceryPreference,
} from "@meal-planner/household-api";
import { Effect } from "effect";

import type { ConfirmedWeek } from "./grocery-brief.js";
import { resolveGroceryChoice } from "./grocery-preferences.model.js";

export const deliveryForm = (week: ConfirmedWeek, inputSha256: string) =>
  ({
    confirmed: false,
    retailerId: week.retailerId,
    inputSha256,
    received: week.review.map(({ stapleId: id, confirmedPacks }) => ({
      lineId: id,
      stapleId: id,
      quantity: confirmedPacks,
    })),
    newNeeds: [],
  }) satisfies GroceryDelivery;

const reconcilePacks = (week: ConfirmedWeek, delivery: GroceryDelivery) =>
  Effect.gen(function* collectPacks() {
    const packs = new Map<
      GroceryPreference["stapleId"],
      { weekly: number; received: number; extra: number }
    >();
    for (const { stapleId: id, confirmedPacks } of week.review) {
      packs.set(id, { weekly: confirmedPacks, received: 0, extra: 0 });
    }
    const lines = new Map<string, GroceryDelivery["received"][number]>();
    for (const row of delivery.received) {
      const prior = lines.get(row.lineId);
      if (prior) {
        if (
          prior.stapleId !== row.stapleId ||
          prior.quantity !== row.quantity
        ) {
          return yield* Effect.fail(
            `Confirm which staple and quantity belong to delivery line ${row.lineId}.`
          );
        }
        continue;
      }
      lines.set(row.lineId, row);
      const item = packs.get(row.stapleId);
      if (!item) {
        return yield* Effect.fail(
          `Check delivery line ${row.lineId}. ${row.stapleId} was not on this week's list.`
        );
      }
      item.received += row.quantity;
      if (item.received > item.weekly) {
        return yield* Effect.fail(
          `Check ${row.stapleId}. Received packs exceed the weekly ${item.weekly}.`
        );
      }
    }
    for (const { stapleId: id, quantity } of delivery.newNeeds) {
      const item = packs.get(id) ?? { weekly: 0, received: 0, extra: 0 };
      if (item.extra) {
        return yield* Effect.fail(
          `Combine the new needs for ${id} into one quantity.`
        );
      }
      packs.set(id, { ...item, extra: quantity });
    }

    const products = new Map<
      GroceryPreference["preferredProductId"],
      GroceryPreference["stapleId"]
    >();
    const topUp = [];
    let totalPacks = 0;
    for (const [id, { weekly, received, extra }] of packs) {
      const packsNeeded = weekly - received + extra;
      if (packsNeeded === 0) {
        continue;
      }
      if (packsNeeded > 99) {
        return yield* Effect.fail(`Review ${id}. Top-up packs exceed 99.`);
      }
      const preference = week.standing.get(id);
      const choice = resolveGroceryChoice(
        { retailerId: week.retailerId, stapleId: id, availability: [] },
        preference
      );
      if ("productId" in choice) {
        const other = products.get(choice.productId);
        if (other) {
          return yield* Effect.fail(
            `Confirm which staple should use ${choice.productId} for the top-up. Both ${other} and ${id} list it.`
          );
        }
        products.set(choice.productId, id);
      }
      topUp.push({
        stapleId: id,
        packsNeeded,
        weeklyPacks: weekly,
        receivedPacks: received,
        additionalPacks: extra,
        choice,
        substitutionPolicy: preference?.substitutionPolicy ?? null,
      });
      totalPacks += packsNeeded;
    }
    return {
      status: "review-only",
      retailerId: week.retailerId,
      pantryStock: "unknown",
      totalPacks,
      topUp,
    };
  });

export const reconcileDelivery = (
  week: ConfirmedWeek,
  inputSha256: string,
  delivery: GroceryDelivery
) => {
  if (
    delivery.retailerId !== week.retailerId ||
    delivery.inputSha256 !== inputSha256
  ) {
    return Effect.fail(
      "This delivery does not match the weekly input and retailer. Request a new delivery form and check the received packs."
    );
  }
  if (!delivery.confirmed) {
    return Effect.fail(
      "Check the received quantities, remove missing items and set confirmed to true."
    );
  }
  return reconcilePacks(week, delivery);
};
