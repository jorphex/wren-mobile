import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dependency = "node_modules/react-native-screens";
const patch = "scripts/patches/react-native-screens-4.26.2.patch";
const checkOnly = process.argv.slice(2);
if (checkOnly.length > 1 || (checkOnly.length && checkOnly[0] !== "--check")) {
  throw new Error(
    "Usage: node scripts/patch-react-native-screens.mjs [--check]",
  );
}
const { version } = JSON.parse(
  readFileSync(
    new URL(`../${dependency}/package.json`, import.meta.url),
    "utf8",
  ),
);
if (version !== "4.26.2") {
  throw new Error(
    "Review the Screens PR4413 backport before changing its version.",
  );
}
function apply(...args) {
  const result = spawnSync(
    "git",
    ["apply", `--directory=${dependency}`, ...args, patch],
    { cwd: root, encoding: "utf8" },
  );
  if (result.error) throw result.error;
  return result;
}
if (apply("--reverse", "--check").status !== 0) {
  if (checkOnly.length) {
    throw new Error("Screens PR4413 backport is missing. Run npm install.");
  }
  const compatible = apply("--check");
  if (compatible.status !== 0) {
    throw new Error(
      `Screens source does not match the backport: ${compatible.stderr}`,
    );
  }
  const result = apply();
  if (result.status !== 0)
    throw new Error(`Screens backport failed: ${result.stderr}`);
}
