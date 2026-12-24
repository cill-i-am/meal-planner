import { sql } from "drizzle-orm";
import { check, primaryKey, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const householdGroceryPreferences = sqliteTable(
  "household_grocery_preferences",
  {
    preferredProductId: text("preferred_product_id").notNull(),
    retailerId: text("retailer_id").notNull(),
    stapleId: text("staple_id").notNull(),
    substitutionPolicy: text("substitution_policy").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.stapleId, table.retailerId] }),
    check(
      "grocery_substitution_policy",
      sql`${table.substitutionPolicy} in ('offer_equivalents', 'preferred_only')`
    ),
  ]
);
