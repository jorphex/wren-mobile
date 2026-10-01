import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path) => readFileSync(path, "utf8");

test("Android fee editing remains qualification-only", () => {
  const capabilities = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  );
  const module = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  );
  assert.match(
    capabilities,
    /DISTRIBUTION_EIP1559_FEE_EDIT_ENABLED\s*=\s*false/u,
  );
  assert.match(
    capabilities,
    /eip1559FeeEditEnabled:\s*Boolean\s*=\s*DISTRIBUTION_EIP1559_FEE_EDIT_ENABLED\s*\|\|\s*qualificationBuild/u,
  );
  assert.match(
    module,
    /"canEditEip1559Fees" to AndroidBuildCapabilities\.eip1559FeeEditEnabled/u,
  );
});

test("iOS fee editing remains disabled", () => {
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
  assert.match(module, /"canEditEip1559Fees": false/u);
});
