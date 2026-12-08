import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
}

test("Android V3 signing checks its distribution gate before parsing", () => {
  const capabilities = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/AndroidBuildCapabilities.kt",
  );
  const module = read(
    "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/WrenVaultModule.kt",
  );
  assert.match(capabilities, /DISTRIBUTION_EIP712_V3_SIGNING_ENABLED = true/);
  assert.match(
    capabilities,
    /DISTRIBUTION_EIP712_V3_SIGNING_ENABLED \|\| qualificationBuild/,
  );
  const gate = module.indexOf(
    "if (!AndroidBuildCapabilities.eip712V3SigningEnabled)",
  );
  const parse = module.indexOf("AndroidEip712RequestParser.parseV3", gate);
  assert.ok(gate >= 0 && parse > gate);
});

test("iOS V3 signing remains disabled before parsing", () => {
  const module = read("modules/wren-vault/ios/WrenVaultModule.swift");
  const flow = read("modules/wren-vault/ios/IOSEIP712V3FlowController.swift");
  assert.match(flow, /static let distributionEnabled = false/);
  assert.match(flow, /static let qualificationEnabled = false/);
  const gate = module.indexOf("guard Self.eip712V3SigningEnabled else");
  const parse = module.indexOf("IOSEIP712V3Request(record: request)", gate);
  assert.ok(gate >= 0 && parse > gate);
  assert.match(module, /"canSignEip712V3": false/);
});
