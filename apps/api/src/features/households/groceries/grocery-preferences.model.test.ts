import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  GroceryPreference,
  GroceryShop,
  resolveGroceryChoice,
} from "./grocery-preferences.model.js";
import type { GroceryDecision } from "./grocery-preferences.model.js";

const scope = { retailerId: "market", stapleId: "sea-salt" };
const preferred = "fine-sea-salt";
const other = "flaky-sea-salt";
const preference = Schema.decodeUnknownSync(GroceryPreference)({
  ...scope,
  preferredProductId: preferred,
  substitutionPolicy: "offer_equivalents",
});

type Observed = "available" | "unavailable" | "unknown";

const observations = (standing: Observed, alternate: Observed) => [
  ...(standing === "unknown"
    ? []
    : [{ availability: standing, productId: preferred }]),
  ...(alternate === "unknown"
    ? []
    : [{ availability: alternate, productId: other }]),
];

const allObservations: readonly Observed[] = [
  "available",
  "unavailable",
  "unknown",
];

const standingModel: Record<Observed, readonly GroceryDecision["_tag"][]> = {
  available: ["Preferred", "Preferred", "Preferred"],
  unavailable: ["NeedsChoice", "Unavailable", "Unavailable"],
  unknown: [
    "AvailabilityUnknown",
    "AvailabilityUnknown",
    "AvailabilityUnknown",
  ],
};

const overrideModel: Record<Observed, GroceryDecision["_tag"]> = {
  available: "ShopOverride",
  unavailable: "Unavailable",
  unknown: "AvailabilityUnknown",
};

describe("grocery resolution model", () => {
  it.each(allObservations)(
    "replays every alternate status with a %s preferred product",
    (standing) => {
      const decisions = allObservations.map((alternate) => {
        const shop = Schema.decodeUnknownSync(GroceryShop)({
          ...scope,
          availability: observations(standing, alternate),
          overrideProductId: other,
        });
        const overridden = resolveGroceryChoice(shop, preference);
        expect(overridden).toEqual({
          _tag: overrideModel[alternate],
          productId: other,
        });
        const next = Schema.decodeUnknownSync(GroceryShop)({
          ...scope,
          availability: observations(standing, alternate),
        });
        return resolveGroceryChoice(next, preference)._tag;
      });
      expect(decisions).toEqual(standingModel[standing]);
    }
  );

  it("rejects contradictory evidence and separates missing from unavailable", () => {
    const decode = Schema.decodeUnknownSync(GroceryShop);
    expect(() =>
      decode({
        ...scope,
        availability: [
          { availability: "available", productId: preferred },
          { availability: "unavailable", productId: preferred },
        ],
      })
    ).toThrow();
    expect(
      resolveGroceryChoice(decode({ ...scope, availability: [] }), undefined)
    ).toEqual({ _tag: "NoPreference" });
    expect(
      resolveGroceryChoice(decode({ ...scope, availability: [] }), preference)
    ).toEqual({ _tag: "AvailabilityUnknown", productId: preferred });
  });
});

describe("standing corrections across shops", () => {
  const decode = Schema.decodeUnknownSync(GroceryShop);
  const corrected = Schema.decodeUnknownSync(GroceryPreference)({
    ...scope,
    preferredProductId: other,
    substitutionPolicy: "preferred_only",
  });
  const available = observations("available", "available");

  it.each([
    { ...scope, retailerId: "second-market" },
    { ...scope, stapleId: "table-salt" },
  ])(
    "ignores an unrelated choice and policy for $retailerId / $stapleId",
    (key) => {
      const shop = decode({ ...key, availability: available });
      expect(resolveGroceryChoice(shop, corrected)).toEqual({
        _tag: "NoPreference",
      });
      expect(
        resolveGroceryChoice(
          decode({
            ...key,
            availability: observations("unavailable", "available"),
          }),
          preference
        )
      ).toEqual({ _tag: "NoPreference" });
      expect(
        resolveGroceryChoice(
          decode({
            ...key,
            availability: available,
            overrideProductId: preferred,
          }),
          corrected
        )
      ).toEqual({ _tag: "ShopOverride", productId: preferred });
    }
  );

  it("keeps a standing correction after a one-shop exception and a visit to another retailer", () => {
    const second = Schema.decodeUnknownSync(GroceryPreference)({
      ...preference,
      retailerId: "second-market",
    });
    const shop = decode({ ...scope, availability: available });
    expect(resolveGroceryChoice(shop, preference)).toEqual({
      _tag: "Preferred",
      productId: preferred,
    });
    expect(
      resolveGroceryChoice(
        decode({ ...shop, overrideProductId: preferred }),
        corrected
      )
    ).toEqual({ _tag: "ShopOverride", productId: preferred });
    expect(
      resolveGroceryChoice(
        decode({ ...shop, retailerId: second.retailerId }),
        second
      )
    ).toEqual({ _tag: "Preferred", productId: preferred });
    expect(resolveGroceryChoice(shop, corrected)).toEqual({
      _tag: "Preferred",
      productId: other,
    });
    expect(
      resolveGroceryChoice(
        decode({
          ...scope,
          availability: observations("available", "unavailable"),
        }),
        corrected
      )
    ).toEqual({ _tag: "Unavailable", productId: other });
  });
});
