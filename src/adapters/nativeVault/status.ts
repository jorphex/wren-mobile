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
    !("qualificationBuild" in value) ||
    typeof value.qualificationBuild !== "boolean" ||
    !("canStoreSecrets" in value) ||
    typeof value.canStoreSecrets !== "boolean" ||
    !("canSign" in value) ||
    typeof value.canSign !== "boolean" ||
    !("canTransferErc20" in value) ||
    typeof value.canTransferErc20 !== "boolean" ||
    !("canRevokeEip7702" in value) ||
    typeof value.canRevokeEip7702 !== "boolean" ||
    !("canExecuteWalletCalls" in value) ||
    typeof value.canExecuteWalletCalls !== "boolean" ||
    (value.qualificationBuild === false &&
      (value.canStoreSecrets !== false ||
        value.canSign !== false ||
        value.canTransferErc20 !== false ||
        value.canRevokeEip7702 !== false ||
        value.canExecuteWalletCalls !== false)) ||
    (value.qualificationBuild === true &&
      (value.canStoreSecrets !== true ||
        value.canSign !== true ||
        value.canTransferErc20 !== true ||
        value.canRevokeEip7702 !== true ||
        value.canExecuteWalletCalls !== true))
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
    qualificationBuild: value.qualificationBuild,
    canStoreSecrets: value.canStoreSecrets,
    canSign: value.canSign,
    canTransferErc20: value.canTransferErc20,
    canRevokeEip7702: value.canRevokeEip7702,
    canExecuteWalletCalls: value.canExecuteWalletCalls,
  });
}
