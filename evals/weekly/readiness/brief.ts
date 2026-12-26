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
const needsInput = (error: string) =>
  Effect.succeed({
    status: "needs-input",
    pantryStock: "unknown",
    supplied: [],
    issues: [error],
  });

const load = Effect.gen(function* loadBrief() {
  const { positionals, values } = yield* Effect.try({
    try: () =>
      parseArgs({
        options: {
          roster: { type: "string", multiple: true },
          "delivery-form": { type: "boolean", multiple: true },
          delivery: { type: "string", multiple: true },
          "delivery-snapshot": { type: "string", multiple: true },
        },
        allowPositionals: true,
      }),
    catch: () => usage,
  });
  const [path] = positionals;
  const {
    roster = [],
    delivery = [],
    "delivery-form": form = [],
    "delivery-snapshot": snapshots = [],
  } = values;
  const single = form.length + delivery.length;
  if (positionals.length > 1 || roster.length > 1 || single > 1) {
    return yield* Effect.fail(usage);
  }
  if (snapshots.length > 32 || (snapshots.length > 0 && single > 0)) {
    return yield* Effect.fail(
      "Use up to 32 --delivery-snapshot files without --delivery or --delivery-form."
    );
  }
  const [rosterPath] = roster;
  const [deliveryPath] = delivery;
  const withDelivery = single > 0 || snapshots.length > 0;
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
  if (form.length > 0) {
    return deliveryForm(confirmed, input);
  }
  const review = (file: string) =>
    readLocal(file, "delivery").pipe(
      Effect.flatMap((data) => reviewDelivery(confirmed, input, data)),
      Effect.catch(needsInput)
    );
  if (deliveryPath !== undefined) {
    return yield* review(deliveryPath);
  }
  return yield* Effect.all(snapshots.map(review));
});

const result = await Effect.runPromise(load.pipe(Effect.catch(needsInput)));
process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
const reports = Array.isArray(result) ? result : [result];
process.exitCode = reports.some(
  (report) => "status" in report && report.status === "needs-input"
)
  ? 1
  : 0;
