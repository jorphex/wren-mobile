import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const VALIDATORS = Object.freeze([
  "../adapters/sqlite/transactionOperations.ts",
  "./eip1559FeeEdit.ts",
  "./transactionActivity.ts",
  "./transactionInspector.ts",
  "../../modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidEip1559FeeEdit.kt",
  "../../modules/wren-vault/ios/IOSEip1559FeeEdit.swift",
]);

test("every durable and platform ERC-20 validator admits zero transfer amounts", async () => {
  for (const relative of VALIDATORS) {
    const source = await readFile(new URL(relative, import.meta.url), "utf8");
    assert.equal(
      source.includes("(?!0{64})"),
      false,
      `${relative} must not reject a zero transfer amount`,
    );
    assert.equal(
      source.includes(
        "(?!0000000000000000000000000000000000000000)[0-9a-f]{40}",
      ),
      true,
      `${relative} must still reject the zero recipient`,
    );
  }
});
