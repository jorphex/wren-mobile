import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args = process.argv.slice(2);
const checkOnly = args.length === 1 && args[0] === "--check";
if (args.length && !checkOnly) {
  throw new Error(
    "Usage: node scripts/patch-native-dependencies.mjs [--check]",
  );
}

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

for (const [name, expectedVersion, label] of [
  ["react-native-screens", "4.26.2", "Screens PR4413 backport"],
  ["expo-sqlite", "57.0.7", "SQLite teardown guard"],
  ["expo-router", "57.0.32", "Router query-string compatibility patch"],
]) {
  const dependency = `node_modules/${name}`;
  const patch = `scripts/patches/${name}-${expectedVersion}.patch`;
  const { version } = JSON.parse(
    readFileSync(
      new URL(`../${dependency}/package.json`, import.meta.url),
      "utf8",
    ),
  );
  if (version !== expectedVersion) {
    throw new Error(
      `Review the ${label} before changing ${name} from ${expectedVersion}.`,
    );
  }
  const apply = (...flags) => {
    const result = spawnSync(
      "git",
      ["apply", `--directory=${dependency}`, ...flags, patch],
      { cwd: root, encoding: "utf8" },
    );
    if (result.error) throw result.error;
    return result;
  };
  if (apply("--reverse", "--check").status === 0) continue;
  if (checkOnly) throw new Error(`${label} is missing. Run npm install.`);
  // git apply checks the entire patch before writing any file.
  const result = apply();
  if (result.status !== 0) throw new Error(`${label} failed: ${result.stderr}`);
}
