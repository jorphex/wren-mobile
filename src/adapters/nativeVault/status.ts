import type { VaultStatus } from "../../ports/vault";

const EXACT_CAPABILITY_NAMES = [
  "canStoreSecrets",
  "canImportKeystore",
  "canDeriveSeedAccounts",
  "canSignPersonalMessage",
  "canSignEip712V3",
  "canSignEip712V4",
  "canSignNativeTransfer",
  "canEditEip1559Fees",
  "canSignContractCall",
  "canTransferErc20",
  "canRevokeEip7702",
  "canSignEip1559Replacement",
  "canSignSweepCall",
  "canExecuteWalletCalls",
  "canExecuteEarnWorkflow",
] as const;

const STATUS_KEYS = [
  "schemaVersion",
  "implementation",
  "coreAbiVersion",
  "coreSelfTestPassed",
  "locked",
  "walletCount",
  "qualificationBuild",
  ...EXACT_CAPABILITY_NAMES,
] as const;

type StatusKey = (typeof STATUS_KEYS)[number];
type NativeStatusRecord = Record<StatusKey, unknown>;

export function validateFoundationStatus(value: unknown): VaultStatus {
  if (typeof value !== "object" || value === null) unsupported();
  const status = value as NativeStatusRecord;
  const keys = Object.keys(value);
  if (
    keys.length !== STATUS_KEYS.length ||
    !STATUS_KEYS.every((name) =>
      Object.prototype.hasOwnProperty.call(status, name),
    ) ||
    status.schemaVersion !== 8 ||
    status.implementation !== "foundation-core-canary" ||
    status.coreAbiVersion !== 1 ||
    status.coreSelfTestPassed !== true ||
    status.locked !== true ||
    status.walletCount !== 0 ||
    typeof status.qualificationBuild !== "boolean" ||
    !EXACT_CAPABILITY_NAMES.every(
      (name) => typeof status[name] === "boolean",
    ) ||
    (status.qualificationBuild === false &&
      EXACT_CAPABILITY_NAMES.some((name) => status[name] !== false))
  ) {
    unsupported();
  }

  return Object.freeze({
    schemaVersion: 8,
    implementation: "foundation-core-canary",
    coreAbiVersion: 1,
    coreSelfTestPassed: true,
    locked: true,
    walletCount: 0,
    qualificationBuild: status.qualificationBuild as boolean,
    canStoreSecrets: status.canStoreSecrets as boolean,
    canImportKeystore: status.canImportKeystore as boolean,
    canDeriveSeedAccounts: status.canDeriveSeedAccounts as boolean,
    canSignPersonalMessage: status.canSignPersonalMessage as boolean,
    canSignEip712V3: status.canSignEip712V3 as boolean,
    canSignEip712V4: status.canSignEip712V4 as boolean,
    canSignNativeTransfer: status.canSignNativeTransfer as boolean,
    canEditEip1559Fees: status.canEditEip1559Fees as boolean,
    canSignContractCall: status.canSignContractCall as boolean,
    canTransferErc20: status.canTransferErc20 as boolean,
    canRevokeEip7702: status.canRevokeEip7702 as boolean,
    canSignEip1559Replacement: status.canSignEip1559Replacement as boolean,
    canSignSweepCall: status.canSignSweepCall as boolean,
    canExecuteWalletCalls: status.canExecuteWalletCalls as boolean,
    canExecuteEarnWorkflow: status.canExecuteEarnWorkflow as boolean,
  });
}

function unsupported(): never {
  throw new Error("Native vault returned an unsupported status");
}
