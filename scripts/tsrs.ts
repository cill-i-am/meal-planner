import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

// WARNING: TSRS's bundled libs accept APIs such as Intl.PluralRules.selectRange that tsc 7.0.2 rejects.
const fromTypeScript = createRequire(
  import.meta.resolve("typescript/package.json")
);
const compiler = fromTypeScript.resolve(
  `@typescript/typescript-${process.platform}-${process.arch}/package.json`
);
const cli = new URL("bin/tsrs", import.meta.resolve("tsrs/package.json"));
const result = spawnSync(
  process.execPath,
  [fileURLToPath(cli), ...process.argv.slice(2)],
  {
    env: {
      ...process.env,
      TSRS_LIB_PATH: path.join(path.dirname(compiler), "lib"),
    },
    stdio: "inherit",
  }
);
if (result.error) {
  throw result.error;
}
process.exitCode = result.status === 0 ? 0 : 1;
