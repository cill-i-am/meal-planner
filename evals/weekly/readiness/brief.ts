import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";

import { Effect } from "effect";

import { readiness } from "./check.js";

const usage = "Use brief.ts [input.json] [--roster roster.json].";
const load = Effect.gen(function* loadBrief() {
  const { positionals, values } = yield* Effect.try({
    try: () =>
      parseArgs({
        options: { roster: { type: "string", multiple: true } },
        allowPositionals: true,
      }),
    catch: () => usage,
  });
  const [path] = positionals;
  const { roster = [] } = values;
  if (positionals.length > 1 || roster.length > 1) {
    return yield* Effect.fail(usage);
  }
  const [rosterPath] = roster;
  const rosterText =
    rosterPath === undefined
      ? undefined
      : yield* Effect.tryPromise({
          try: () => readFile(rosterPath, "utf-8"),
          catch: () => "Supply a readable local roster file.",
        });
  const input = yield* Effect.tryPromise({
    try: () => {
      if (path !== undefined) {
        return readFile(path, "utf-8");
      }
      return process.stdin.isTTY ? Promise.resolve("") : text(process.stdin);
    },
    catch: () => "Supply a readable local input file.",
  });
  return yield* readiness(input, rosterText);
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
process.exitCode = result.status === "ready-for-comparison" ? 0 : 1;
