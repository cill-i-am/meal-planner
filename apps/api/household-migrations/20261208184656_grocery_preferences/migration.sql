CREATE TABLE `household_grocery_preferences` (
	`preferred_product_id` text NOT NULL,
	`retailer_id` text NOT NULL,
	`staple_id` text NOT NULL,
	`substitution_policy` text NOT NULL,
	CONSTRAINT `household_grocery_preferences_pk` PRIMARY KEY(`staple_id`, `retailer_id`),
	CONSTRAINT "grocery_substitution_policy" CHECK("substitution_policy" in ('offer_equivalents', 'preferred_only'))
);
