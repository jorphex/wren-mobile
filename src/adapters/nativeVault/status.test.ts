import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { validateFoundationStatus } from "./status";

const VALID_STATUS = Object.freeze({
  schemaVersion: 2,
  implementation: "foundation-core-canary",
  coreAbiVersion: 1,
  coreSelfTestPassed: true,
  locked: true,
  walletCount: 0,
  qualificationBuild: false,
  canStoreSecrets: false,
  canSign: false,
  canTransferErc20: false,
  canRevokeEip7702: false,
  canExecuteWalletCalls: false,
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
          schemaVersion: 1,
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
        canSign: true,
        canTransferErc20: true,
        canRevokeEip7702: true,
        canExecuteWalletCalls: true,
      }),
      {
        ...VALID_STATUS,
        qualificationBuild: true,
        canStoreSecrets: true,
        canSign: true,
        canTransferErc20: true,
        canRevokeEip7702: true,
        canExecuteWalletCalls: true,
      },
    );
    assert.throws(
      () => validateFoundationStatus({ ...VALID_STATUS, canSign: true }),
      /unsupported status/,
    );
    assert.throws(
      () =>
        validateFoundationStatus({
          ...VALID_STATUS,
          qualificationBuild: true,
          canStoreSecrets: true,
          canSign: true,
          canTransferErc20: false,
          canRevokeEip7702: true,
          canExecuteWalletCalls: true,
        }),
      /unsupported status/,
    );
    assert.throws(
      () =>
        validateFoundationStatus({
          ...VALID_STATUS,
          qualificationBuild: true,
          canStoreSecrets: false,
          canSign: true,
          canTransferErc20: true,
          canRevokeEip7702: true,
          canExecuteWalletCalls: true,
        }),
      /unsupported status/,
    );
    assert.throws(
      () => validateFoundationStatus({ ...VALID_STATUS, walletCount: 1 }),
      /unsupported status/,
    );
  });
});
