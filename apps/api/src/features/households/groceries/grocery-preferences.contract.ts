import { Schema } from "effect";

import { HouseholdMemberAdmission } from "../rpc/command-envelope.js";
import { GroceryPreference, GroceryShop } from "./grocery-preferences.model.js";
import type { GroceryResolution } from "./grocery-preferences.model.js";

export const GrocerySaveInput = Schema.Struct({
  admission: HouseholdMemberAdmission,
  preference: Schema.toEncoded(GroceryPreference),
});
export type GrocerySaveInput = typeof GrocerySaveInput.Type;

export const GroceryPreferenceQuery = Schema.Struct({
  retailerId: GroceryPreference.fields.retailerId,
  stapleIds: Schema.Array(GroceryPreference.fields.stapleId),
});
export type GroceryPreferenceQuery = typeof GroceryPreferenceQuery.Type;

export const GroceryReadInput = Schema.Struct({
  admission: HouseholdMemberAdmission,
  query: GroceryPreferenceQuery,
});
export type GroceryReadInput = typeof GroceryReadInput.Type;

export const GroceryResolveInput = Schema.Struct({
  admission: HouseholdMemberAdmission,
  shop: Schema.toEncoded(GroceryShop),
});
export type GroceryResolveInput = typeof GroceryResolveInput.Type;

export type GroceryPreferenceWire = typeof GroceryPreference.Encoded;
export type GroceryResolutionWire = typeof GroceryResolution.Encoded;

export const GroceryPersistenceFailure = Schema.TaggedStruct(
  "GroceryPersistenceFailure",
  {
    operation: Schema.Literals(["read", "save"]),
  }
);
export type GroceryPersistenceFailure = typeof GroceryPersistenceFailure.Type;
