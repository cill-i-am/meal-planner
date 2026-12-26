import type {
  GroceryDelivery,
  GroceryPreference,
} from "@meal-planner/household-api";
import * as Effect from "effect/Effect";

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

const lineDecision = (row: GroceryDelivery["received"][number]) =>
  "quantity" in row
    ? {
        lineId: row.lineId,
        stapleId: row.stapleId,
        pickedProductId: null,
        pickedQuantity: row.quantity,
        acceptedQuantity: row.quantity,
      }
    : row;

const confirmedLines = (delivery: GroceryDelivery) =>
  Effect.gen(function* reconcileLineDecisions() {
    const lines = new Map<string, ReturnType<typeof lineDecision>>();
    for (const row of delivery.received) {
      const current = lineDecision(row);
      const prior = lines.get(current.lineId);
      if (
        prior &&
        (prior.stapleId !== current.stapleId ||
          prior.pickedProductId !== current.pickedProductId ||
          prior.pickedQuantity !== current.pickedQuantity ||
          (prior.acceptedQuantity !== null &&
            current.acceptedQuantity !== null &&
            prior.acceptedQuantity !== current.acceptedQuantity))
      ) {
        return yield* Effect.fail(
          prior.pickedProductId === null && current.pickedProductId === null
            ? `Confirm which staple and quantity belong to delivery line ${row.lineId}.`
            : `Confirm the product and quantity kept for delivery line ${row.lineId}. Its entries disagree.`
        );
      }
      if (!prior || prior.acceptedQuantity === null) {
        lines.set(current.lineId, current);
      }
    }
    const accepted = [];
    for (const line of [...lines.values()].toSorted((left, right) =>
      left.lineId.localeCompare(right.lineId)
    )) {
      const {
        lineId,
        stapleId,
        acceptedQuantity,
        pickedProductId,
        pickedQuantity,
      } = line;
      if (acceptedQuantity === null) {
        return yield* Effect.fail(
          `How many of the ${pickedQuantity} packs of ${pickedProductId} did you keep for ${stapleId} (line ${lineId})? Count each pack once. Enter 0 if all went back.`
        );
      }
      if (acceptedQuantity > pickedQuantity) {
        return yield* Effect.fail(
          `Check delivery line ${lineId}. You cannot keep more than the ${pickedQuantity} packs picked.`
        );
      }
      accepted.push({ lineId, stapleId, quantity: acceptedQuantity });
    }
    if (!delivery.confirmed) {
      return yield* Effect.fail(
        "Check the received quantities, remove missing items and set confirmed to true."
      );
    }
    return accepted;
  });

const reconcilePacks = (week: ConfirmedWeek, delivery: GroceryDelivery) =>
  Effect.gen(function* collectPacks() {
    const packs = new Map<
      GroceryPreference["stapleId"],
      { weekly: number; received: number; extra: number }
    >();
    for (const { stapleId: id, confirmedPacks } of week.review) {
      packs.set(id, { weekly: confirmedPacks, received: 0, extra: 0 });
    }
    const acceptedLines = yield* confirmedLines(delivery);
    for (const row of acceptedLines) {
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
  return reconcilePacks(week, delivery);
};
