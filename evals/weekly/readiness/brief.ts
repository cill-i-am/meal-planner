import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

import * as Effect from "effect/Effect";

import { readiness } from "./check.js";
import { deliveryForm, reviewDelivery } from "./top-up.js";

const usage =
  "Use brief.ts [input.json] [--roster roster.json [--delivery-form | --delivery delivery.json]].";
const readLocal = (path: string, label: string) =>
  Effect.tryPromise({
    try: () => readFile(path, "utf-8"),
    catch: () => `Supply a readable local ${label} file.`,
  });

const load = Effect.gen(function* loadBrief() {
  const { positionals, values } = yield* Effect.try({
    try: () =>
      parseArgs({
        options: {
          roster: { type: "string", multiple: true },
          "delivery-form": { type: "boolean", multiple: true },
          delivery: { type: "string", multiple: true },
        },
        allowPositionals: true,
      }),
    catch: () => usage,
  });
  const [path] = positionals;
  const { roster = [], delivery = [], "delivery-form": form = [] } = values;
  if (
    positionals.length > 1 ||
    roster.length > 1 ||
    form.length + delivery.length > 1
  ) {
    return yield* Effect.fail(usage);
  }
  const [rosterPath] = roster;
  const [deliveryPath] = delivery;
  const withDelivery = form.length > 0 || deliveryPath !== undefined;
  if (withDelivery && rosterPath === undefined) {
    return yield* Effect.fail(
      "Supply --roster with the separate plan before checking a delivery."
    );
  }
  const rosterText =
    rosterPath === undefined
      ? undefined
      : yield* readLocal(rosterPath, "roster");
  const input =
    path === undefined
      ? yield* Effect.tryPromise({
          try: () =>
            process.stdin.isTTY ? Promise.resolve("") : text(process.stdin),
          catch: () => "Supply readable JSON on standard input.",
        })
      : yield* readLocal(path, "input");
  const { brief, confirmed } = yield* readiness(input, rosterText);
  if (!withDelivery || !confirmed) {
    return brief;
  }
  if (deliveryPath === undefined) {
    return deliveryForm(confirmed, input);
  }
  const deliveryText = yield* readLocal(deliveryPath, "delivery");
  return yield* reviewDelivery(confirmed, input, deliveryText);
});

const result = await Effect.runPromise(
  load.pipe(
    Effect.catch((error) =>
      Effect.succeed({
        status: "needs-input",
        pantryStock: "unknown",
        supplied: [],
        issues: [error],
      })
    )
  )
);
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
process.exitCode =
  "status" in result && result.status === "needs-input" ? 1 : 0;
