import { createHash } from "node:crypto";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import type { ConfirmedWeek } from "../../../apps/api/src/features/households/groceries/grocery-brief.js";
import {
  deliveryForm as form,
  reconcileDelivery,
} from "../../../apps/api/src/features/households/groceries/top-up.js";
import { GroceryDelivery } from "../../../packages/household-api/src/grocery-review.js";

const fingerprint = (input: string) =>
  createHash("sha256").update(input).digest("hex");

export const deliveryForm = (week: ConfirmedWeek, input: string) =>
  form(week, fingerprint(input));

export const reviewDelivery = (
  week: ConfirmedWeek,
  input: string,
  text: string
) =>
  Effect.gen(function* reviewConfirmedDelivery() {
    const delivery = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(GroceryDelivery)
    )(text, { onExcessProperty: "error" }).pipe(
      Effect.mapError((error) => {
        const [issue] = SchemaIssue.makeFormatterStandardSchemaV1()(
          error.issue
        ).issues;
        const [section, index, field] = issue?.path ?? [];
        if (
          section === "received" &&
          (field === "pickedProductId" ||
            field === "pickedQuantity" ||
            field === "acceptedQuantity")
        ) {
          return `Check received.${String(index)}. For a pick replace quantity with pickedProductId, pickedQuantity and acceptedQuantity. Use null until confirmed, then enter a whole number from zero to the amount picked.`;
        }
        return `Correct the delivery at ${issue?.path?.join(".") || "document"}. Use --delivery-form for the expected fields.`;
      })
    );
    return yield* reconcileDelivery(week, fingerprint(input), delivery);
  });
