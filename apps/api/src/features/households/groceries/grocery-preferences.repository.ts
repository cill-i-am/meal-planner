import { and, eq, inArray, sql } from "drizzle-orm";
import type { EffectSQLiteDoDatabase } from "drizzle-orm/effect-sqlite-do";
import { Effect, Schema } from "effect";

import type { GroceryPreferenceQuery } from "./grocery-preferences.contract.js";
import { GroceryPersistenceFailure } from "./grocery-preferences.contract.js";
import { householdGroceryPreferences } from "./grocery-preferences.database-schema.js";
import { GroceryPreference } from "./grocery-preferences.model.js";
import type { GroceryPreferenceKey } from "./grocery-preferences.model.js";

export const makeGroceryPreferencesRepository = (
  database: EffectSQLiteDoDatabase
) => ({
  readMany: ({ retailerId, stapleIds }: GroceryPreferenceQuery) =>
    database
      .select()
      .from(householdGroceryPreferences)
      .where(
        and(
          eq(householdGroceryPreferences.retailerId, retailerId),
          inArray(
            householdGroceryPreferences.stapleId,
            sql`(select value from json_each(${JSON.stringify(stapleIds)}))`
          )
        )
      )
      .orderBy(householdGroceryPreferences.stapleId)
      .pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Array(GroceryPreference))
        ),
        Effect.mapError(() =>
          GroceryPersistenceFailure.make({ operation: "read" })
        )
      ),
  read: ({ retailerId, stapleId }: GroceryPreferenceKey) =>
    Effect.gen(function* readGroceryPreference() {
      const [row] = yield* database
        .select()
        .from(householdGroceryPreferences)
        .where(
          and(
            eq(householdGroceryPreferences.retailerId, retailerId),
            eq(householdGroceryPreferences.stapleId, stapleId)
          )
        )
        .limit(1);
      return row === undefined
        ? undefined
        : yield* Schema.decodeUnknownEffect(GroceryPreference)(row);
    }).pipe(
      Effect.mapError(() =>
        GroceryPersistenceFailure.make({ operation: "read" })
      )
    ),
  save: (preference: GroceryPreference) =>
    database
      .insert(householdGroceryPreferences)
      .values(preference)
      .onConflictDoUpdate({
        set: {
          preferredProductId: preference.preferredProductId,
          substitutionPolicy: preference.substitutionPolicy,
        },
        target: [
          householdGroceryPreferences.stapleId,
          householdGroceryPreferences.retailerId,
        ],
      })
      .pipe(
        Effect.mapError(() =>
          GroceryPersistenceFailure.make({ operation: "save" })
        ),
        Effect.as(preference)
      ),
});
