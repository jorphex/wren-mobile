import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateFoundationStatus } from "./status";

const VALID_STATUS = Object.freeze({
  schemaVersion: 8,
  implementation: "foundation-core-canary",
  coreAbiVersion: 1,
  coreSelfTestPassed: true,
  locked: true,
  walletCount: 0,
  qualificationBuild: false,
  canStoreSecrets: false,
  canImportKeystore: false,
  canDeriveSeedAccounts: false,
  canSignPersonalMessage: false,
  canSignEip712V3: false,
  canSignEip712V4: false,
  canSignNativeTransfer: false,
  canEditEip1559Fees: false,
  canSignContractCall: false,
  canTransferErc20: false,
  canRevokeEip7702: false,
  canSignEip1559Replacement: false,
  canSignSweepCall: false,
  canExecuteWalletCalls: false,
  canExecuteEarnWorkflow: false,
});

describe("native vault status admission", () => {
  it("accepts only the linked, passing core canary", () => {
    assert.deepEqual(validateFoundationStatus(VALID_STATUS), VALID_STATUS);
  });

  it("rejects an old native binary or failed core self-test", () => {
    assert.throws(
      () =>
        validateFoundationStatus({
          ...VALID_STATUS,
          schemaVersion: 2,
          implementation: "foundation",
        }),
      /unsupported status/,
    );
    assert.throws(
      () =>
        validateFoundationStatus({
          ...VALID_STATUS,
          coreSelfTestPassed: false,
        }),
      /unsupported status/,
    );
  });

  it("accepts only capability sets that match the native build identity", () => {
    assert.deepEqual(
      validateFoundationStatus({
        ...VALID_STATUS,
        qualificationBuild: true,
        canStoreSecrets: true,
        canImportKeystore: true,
        canDeriveSeedAccounts: true,
        canSignPersonalMessage: true,
        canSignEip712V3: true,
        canSignEip712V4: true,
        canSignNativeTransfer: true,
        canEditEip1559Fees: true,
        canSignContractCall: true,
        canTransferErc20: true,
        canRevokeEip7702: true,
        canSignEip1559Replacement: true,
        canSignSweepCall: true,
        canExecuteWalletCalls: true,
        canExecuteEarnWorkflow: true,
      }),
      {
        ...VALID_STATUS,
        qualificationBuild: true,
        canStoreSecrets: true,
        canImportKeystore: true,
        canDeriveSeedAccounts: true,
        canSignPersonalMessage: true,
        canSignEip712V3: true,
        canSignEip712V4: true,
        canSignNativeTransfer: true,
        canEditEip1559Fees: true,
        canSignContractCall: true,
        canTransferErc20: true,
        canRevokeEip7702: true,
        canSignEip1559Replacement: true,
        canSignSweepCall: true,
        canExecuteWalletCalls: true,
        canExecuteEarnWorkflow: true,
      },
    );
    assert.deepEqual(
      validateFoundationStatus({
        ...VALID_STATUS,
        qualificationBuild: true,
        canStoreSecrets: true,
        canImportKeystore: true,
        canDeriveSeedAccounts: true,
        canSignPersonalMessage: true,
        canSignEip712V3: true,
        canSignEip712V4: true,
        canSignNativeTransfer: true,
        canEditEip1559Fees: true,
        canSignContractCall: true,
        canTransferErc20: false,
        canRevokeEip7702: false,
        canSignEip1559Replacement: true,
        canSignSweepCall: false,
        canExecuteWalletCalls: true,
        canExecuteEarnWorkflow: false,
      }),
      {
        ...VALID_STATUS,
        qualificationBuild: true,
        canStoreSecrets: true,
        canImportKeystore: true,
        canDeriveSeedAccounts: true,
        canSignPersonalMessage: true,
        canSignEip712V3: true,
        canSignEip712V4: true,
        canSignNativeTransfer: true,
        canEditEip1559Fees: true,
        canSignContractCall: true,
        canTransferErc20: false,
        canRevokeEip7702: false,
        canSignEip1559Replacement: true,
        canSignSweepCall: false,
        canExecuteWalletCalls: true,
        canExecuteEarnWorkflow: false,
      },
    );
    assert.throws(
      () => validateFoundationStatus({ ...VALID_STATUS, walletCount: 1 }),
      /unsupported status/,
    );
    assert.deepEqual(
      validateFoundationStatus({
        ...VALID_STATUS,
        canSignNativeTransfer: true,
      }),
      {
        ...VALID_STATUS,
        canSignNativeTransfer: true,
      },
    );
    assert.throws(
      () =>
        validateFoundationStatus({
          ...VALID_STATUS,
          canSignNativeTransfer: "true",
        }),
      /unsupported status/,
    );
    assert.throws(
      () => validateFoundationStatus({ ...VALID_STATUS, canSign: false }),
      /unsupported status/,
    );
    assert.throws(
      () => validateFoundationStatus({ ...VALID_STATUS, futureFlag: false }),
      /unsupported status/,
    );
    const { canSignEip712V4: _removed, ...missingCapability } = VALID_STATUS;
    assert.throws(
      () => validateFoundationStatus(missingCapability),
      /unsupported status/,
    );
  });
});
