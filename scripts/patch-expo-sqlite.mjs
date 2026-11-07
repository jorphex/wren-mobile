import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dependency = "node_modules/expo-sqlite";
const project = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8"),
);
if (
  !project.expo?.autolinking?.android?.buildFromSource?.includes("expo-sqlite")
) {
  throw new Error(
    "The SQLite teardown guard requires expo-sqlite to build from source on Android.",
  );
}

const patch = "scripts/patches/expo-sqlite-57.0.4.patch";
const checkOnly = process.argv.slice(2);
if (checkOnly.length > 1 || (checkOnly.length && checkOnly[0] !== "--check")) {
  throw new Error("Usage: node scripts/patch-expo-sqlite.mjs [--check]");
}
const { version } = JSON.parse(
  readFileSync(
    new URL(`../${dependency}/package.json`, import.meta.url),
    "utf8",
  ),
);
if (version !== "57.0.4") {
  throw new Error(
    "Review the SQLite teardown guard before changing its version.",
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
    throw new Error("SQLite teardown guard is missing. Run npm install.");
  }
  const compatible = apply("--check");
  if (compatible.status !== 0) {
    throw new Error(
      `SQLite source does not match the backport: ${compatible.stderr}`,
    );
  }
  const result = apply();
  if (result.status !== 0)
    throw new Error(`SQLite teardown guard failed: ${result.stderr}`);
}
