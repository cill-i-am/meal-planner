import { createHash } from "node:crypto";

import { Effect, Schema, SchemaIssue } from "effect";

import {
  GroceryPreference,
  resolveGroceryChoice,
} from "../../../apps/api/src/features/households/groceries/grocery-preferences.model.js";
import type { ConfirmedWeek } from "./check.js";

const { retailerId, stapleId } = GroceryPreference.fields;
const packCount = (minimum: number) =>
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum, maximum: 99 })));
const Received = Schema.Struct({
  lineId: Schema.String.pipe(
    Schema.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u))
  ),
  stapleId,
  quantity: packCount(0),
});
const Delivery = Schema.Struct({
  confirmed: Schema.Boolean,
  retailerId,
  inputSha256: Schema.String.pipe(
    Schema.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
  ),
  received: Schema.Array(Received),
  newNeeds: Schema.Array(Schema.Struct({ stapleId, quantity: packCount(1) })),
});

const fingerprint = (input: string) =>
  createHash("sha256").update(input).digest("hex");

export const deliveryForm = (week: ConfirmedWeek, input: string) =>
  ({
    confirmed: false,
    retailerId: week.retailerId,
    inputSha256: fingerprint(input),
    received: week.review.map(({ stapleId: id, confirmedPacks }) => ({
      lineId: id,
      stapleId: id,
      quantity: confirmedPacks,
    })),
    newNeeds: [],
  }) satisfies typeof Delivery.Type;

const reconcile = (week: ConfirmedWeek, delivery: typeof Delivery.Type) =>
  Effect.gen(function* reconcilePacks() {
    const packs = new Map<
      typeof stapleId.Type,
      { weekly: number; received: number; extra: number }
    >();
    for (const { stapleId: id, confirmedPacks } of week.review) {
      packs.set(id, { weekly: confirmedPacks, received: 0, extra: 0 });
    }
    const lines = new Map<string, typeof Received.Type>();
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
      typeof stapleId.Type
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

export const reviewDelivery = (
  week: ConfirmedWeek,
  input: string,
  text: string
) =>
  Effect.gen(function* reviewConfirmedDelivery() {
    const delivery = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Delivery)
    )(text, { onExcessProperty: "error" }).pipe(
      Effect.mapError((error) => {
        const [issue] = SchemaIssue.makeFormatterStandardSchemaV1()(
          error.issue
        ).issues;
        return `Correct the delivery at ${issue?.path?.join(".") || "document"}. Use --delivery-form for the expected fields.`;
      })
    );
    if (
      delivery.retailerId !== week.retailerId ||
      delivery.inputSha256 !== fingerprint(input)
    ) {
      return yield* Effect.fail(
        "This delivery does not match the weekly input and retailer. Regenerate --delivery-form and check the received packs."
      );
    }
    if (!delivery.confirmed) {
      return yield* Effect.fail(
        "Check the received quantities, remove missing items and set confirmed to true."
      );
    }
    return yield* reconcile(week, delivery);
  });
