import { Schema } from "effect";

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

const GroceryPreferenceKey = Schema.Struct({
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

const ProductAvailability = Schema.Struct({
  availability: Schema.Literals(["available", "unavailable"]),
  productId: RetailerProductId,
});
const ShopAvailability = Schema.Array(ProductAvailability).pipe(
  Schema.check(
    Schema.isMaxLength(50),
    Schema.makeFilter(
      (products) =>
        new Set(products.map(({ productId }) => productId)).size ===
        products.length,
      { title: "unique product IDs" }
    )
  )
);

export const GroceryShop = Schema.Struct({
  ...GroceryPreferenceKey.fields,
  availability: ShopAvailability,
  overrideProductId: Schema.optionalKey(RetailerProductId),
});
export type GroceryShop = typeof GroceryShop.Type;

export const GroceryDecision = Schema.Union([
  Schema.TaggedStruct("ShopOverride", { productId: RetailerProductId }),
  Schema.TaggedStruct("Preferred", { productId: RetailerProductId }),
  Schema.TaggedStruct("NeedsChoice", {
    alternatives: Schema.NonEmptyArray(RetailerProductId),
    preferredProductId: RetailerProductId,
  }),
  Schema.TaggedStruct("AvailabilityUnknown", { productId: RetailerProductId }),
  Schema.TaggedStruct("Unavailable", { productId: RetailerProductId }),
  Schema.TaggedStruct("NoPreference", {}),
]);
export type GroceryDecision = typeof GroceryDecision.Type;

export const GroceryResolution = Schema.Struct({
  decision: GroceryDecision,
  preference: Schema.NullOr(GroceryPreference),
});

/** Interpret availability for this staple and retailer using only this shop's evidence. */
export const resolveGroceryChoice = (
  shop: GroceryShop,
  preference: GroceryPreference | undefined
) => {
  const standing =
    preference?.retailerId === shop.retailerId &&
    preference.stapleId === shop.stapleId
      ? preference
      : undefined;
  const override = shop.overrideProductId;
  const productId = override ?? standing?.preferredProductId;
  if (productId === undefined) {
    return { _tag: "NoPreference" } satisfies GroceryDecision;
  }

  const observation = shop.availability.find(
    (product) => product.productId === productId
  );
  if (observation === undefined) {
    return { _tag: "AvailabilityUnknown", productId } satisfies GroceryDecision;
  }
  if (observation.availability === "available") {
    return {
      _tag: override === undefined ? "Preferred" : "ShopOverride",
      productId,
    } satisfies GroceryDecision;
  }
  if (
    override === undefined &&
    standing?.substitutionPolicy === "offer_equivalents"
  ) {
    const [first, ...rest] = shop.availability
      .filter((product) => product.availability === "available")
      .map((product) => product.productId);
    if (first !== undefined) {
      return {
        _tag: "NeedsChoice",
        alternatives: [first, ...rest],
        preferredProductId: productId,
      } satisfies GroceryDecision;
    }
  }
  return { _tag: "Unavailable", productId } satisfies GroceryDecision;
};
