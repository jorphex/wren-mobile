import type { VaultStatus } from "../../ports/vault";

export function validateFoundationStatus(value: unknown): VaultStatus {
  if (
    typeof value !== "object" ||
    value === null ||
    !("schemaVersion" in value) ||
    value.schemaVersion !== 2 ||
    !("implementation" in value) ||
    value.implementation !== "foundation-core-canary" ||
    !("coreAbiVersion" in value) ||
    value.coreAbiVersion !== 1 ||
    !("coreSelfTestPassed" in value) ||
    value.coreSelfTestPassed !== true ||
    !("locked" in value) ||
    value.locked !== true ||
    !("walletCount" in value) ||
    value.walletCount !== 0 ||
    !("canStoreSecrets" in value) ||
    value.canStoreSecrets !== false ||
    !("canSign" in value) ||
    value.canSign !== false
  ) {
    throw new Error("Native vault returned an unsupported status");
  }

  return Object.freeze({
    schemaVersion: 2,
    implementation: "foundation-core-canary",
    coreAbiVersion: 1,
    coreSelfTestPassed: true,
    locked: true,
    walletCount: 0,
    canStoreSecrets: false,
    canSign: false,
  });
}
