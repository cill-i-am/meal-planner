import { Schema } from "effect";

import { DecideMealPlanPayload } from "./meal-plan.js";

const Slug = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    Schema.isMaxLength(80)
  )
);

const StapleId = Slug.pipe(Schema.brand("StapleId"));
const RetailerId = Slug.pipe(Schema.brand("RetailerId"));
const RetailerProductId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u)),
  Schema.brand("RetailerProductId")
);
const SubstitutionPolicy = Schema.Literals([
  "offer_equivalents",
  "preferred_only",
]);

export const GroceryPreferenceKey = Schema.Struct({
  retailerId: RetailerId,
  stapleId: StapleId,
});
export type GroceryPreferenceKey = typeof GroceryPreferenceKey.Type;

export const GroceryPreference = Schema.Struct({
  ...GroceryPreferenceKey.fields,
  preferredProductId: RetailerProductId,
  substitutionPolicy: SubstitutionPolicy,
});
export type GroceryPreference = typeof GroceryPreference.Type;

const key = Schema.String.pipe(
  Schema.check(Schema.isNonEmpty(), Schema.isTrimmed())
);
const { retailerId, stapleId, preferredProductId, substitutionPolicy } =
  GroceryPreference.fields;
export const GroceryPacks = Schema.Array(
  Schema.Struct({
    stapleId,
    quantity: Schema.optionalKey(
      Schema.Int.pipe(
        Schema.check(Schema.isBetween({ minimum: 1, maximum: 99 }))
      )
    ),
  })
);
export const GroceryInputs = Schema.Struct({
  retailerId: Schema.optionalKey(retailerId),
  events: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ eventId: key, packs: Schema.optionalKey(GroceryPacks) })
    )
  ),
  household: Schema.optionalKey(GroceryPacks),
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

const packCount = (minimum: number) =>
  Schema.Int.pipe(Schema.check(Schema.isBetween({ minimum, maximum: 99 })));
const deliveryLine = {
  lineId: Schema.String.pipe(
    Schema.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u))
  ),
  stapleId,
};
const Received = Schema.Union([
  Schema.Struct({ ...deliveryLine, quantity: packCount(0) }),
  Schema.Struct({
    ...deliveryLine,
    pickedProductId: preferredProductId,
    pickedQuantity: packCount(1),
    acceptedQuantity: Schema.NullOr(packCount(0)),
  }),
]);
export const GroceryDelivery = Schema.Struct({
  confirmed: Schema.Boolean,
  retailerId,
  inputSha256: Schema.String.pipe(
    Schema.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
  ),
  received: Schema.Array(Received),
  newNeeds: Schema.Array(Schema.Struct({ stapleId, quantity: packCount(1) })),
});

export type GroceryDelivery = typeof GroceryDelivery.Type;
export const GroceryReviewPayload = Schema.Struct({
  ...GroceryInputs.fields,
  expectedRevision: DecideMealPlanPayload.fields.expectedRevision,
  delivery: Schema.optionalKey(GroceryDelivery),
}).pipe(Schema.annotate({ parseOptions: { onExcessProperty: "error" } }));
export type GroceryReviewPayload = typeof GroceryReviewPayload.Type;

const GroceryLine = Schema.Struct({
  lineId: stapleId,
  label: Schema.String,
  quantity: Schema.Struct({
    amount: packCount(1),
    unit: Schema.Literal("pack"),
  }),
  choice: Schema.Union([
    Schema.TaggedStruct("Unresolved", {}),
    Schema.TaggedStruct("Preferred", {
      productId: preferredProductId,
      substitutionPolicy,
    }),
    Schema.TaggedStruct("ShopOverride", {
      productId: preferredProductId,
      substitutionPolicy: Schema.NullOr(substitutionPolicy),
    }),
  ]),
});
export type GroceryLine = typeof GroceryLine.Type;

const evidence = {
  availability: Schema.Literal("unknown"),
  pantryStock: Schema.Literal("unknown"),
};
const reviewed = {
  ...evidence,
  status: Schema.Literal("review-only"),
  retailerId,
  lines: Schema.Array(GroceryLine),
  totalPacks: Schema.Int,
};
export const GroceryReviewResponse = Schema.Union([
  Schema.Struct({
    ...evidence,
    status: Schema.Literal("needs-input"),
    issues: Schema.Array(Schema.String),
  }),
  Schema.Struct({
    ...reviewed,
    shop: Schema.Literal("weekly"),
    deliveryForm: GroceryDelivery,
  }),
  Schema.Struct({ ...reviewed, shop: Schema.Literal("top-up") }),
]);
export type GroceryReviewResponse = typeof GroceryReviewResponse.Type;
