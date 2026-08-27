import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const root = new URL("../", import.meta.url);
const generator = new URL(
  "./generate-reviewed-token-catalog.mjs",
  import.meta.url,
);

test("reviewed-token generator rejects stale generated output byte-for-byte", () => {
  const directory = mkdtempSync(join(tmpdir(), "wren-reviewed-token-"));
  const target = join(directory, "reviewedTokenCatalog.generated.ts");
  try {
    writeFileSync(target, "stale\n");
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [generator.pathname, "--check", "--target", target],
          {
            cwd: root.pathname,
            stdio: "pipe",
          },
        ),
      /generated source is stale/u,
    );
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
});

test("reviewed-token native presentation catalogs match the pinned source", () => {
  execFileSync(process.execPath, [generator.pathname, "--check"], {
    cwd: root.pathname,
    stdio: "pipe",
  });
});
