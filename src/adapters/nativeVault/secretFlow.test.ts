import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { getAddress } from "ethers";

import {
  assertVaultId,
  decodeCreatedSecretFlowResult,
  decodeSeedAccountDerivationResult,
  decodeReconciliationResult,
  decodeRecoverySecretFlowResult,
  decodeRecoveredSecretFlowResult,
  decodeVaultDeletionAuthorizationResult,
  decodeVaultDeletionResult,
  encodeVaultReconciliationSnapshotForNative,
  buildVaultReconciliationSnapshot,
  normalizeVaultAdmissions,
  normalizeVaultReconciliationSnapshot,
} from "./secretFlow";

const SEED_RESULT = {
  outcome: "created" as const,
  vaultId: "01".repeat(16),
  accountType: "seed" as const,
  address: `0x${"ab".repeat(20)}`,
  derivationPath: "m/44'/60'/0'/0/0",
};
const SELECTED_CHAIN_AUTHORITY = Object.freeze({
  chainId: "eip155:1" as const,
  configFingerprint: `0x${"12".repeat(32)}` as const,
});

describe("native secret flow result validation", () => {
  test("fails closed on non-object native values", () => {
    assert.throws(() => decodeCreatedSecretFlowResult("seed", null));
    assert.throws(() => decodeRecoverySecretFlowResult([]));
  });

  test("accepts only canonical public seed metadata", () => {
    assert.deepEqual(
      decodeCreatedSecretFlowResult("seed", SEED_RESULT),
      SEED_RESULT,
    );
    assert.throws(() =>
      decodeCreatedSecretFlowResult("private-key", SEED_RESULT),
    );
    assert.throws(() =>
      decodeCreatedSecretFlowResult("seed", {
        ...SEED_RESULT,
        derivationPath: "m/44'/60'/0'/0/1",
      }),
    );
    assert.throws(() =>
      decodeCreatedSecretFlowResult("seed", {
        ...SEED_RESULT,
        address: `0x${"AB".repeat(20)}`,
      }),
    );
    assert.throws(() =>
      decodeCreatedSecretFlowResult("seed", {
        ...SEED_RESULT,
        phrase: "must never cross the bridge",
      } as typeof SEED_RESULT),
    );
    assert.throws(() =>
      decodeCreatedSecretFlowResult("seed", {
        outcome: "cancelled",
        phrase: "must never cross the bridge",
      } as { outcome: "cancelled" }),
    );
  });

  test("accepts only exact checksummed public derived metadata", () => {
    const vaultId = "01".repeat(16);
    const address = getAddress(`0x${"ef".repeat(20)}`);
    assert.deepEqual(
      decodeSeedAccountDerivationResult(
        { vaultId, index: 1 },
        {
          outcome: "derived",
          vaultId,
          index: 1,
          derivationPath: "m/44'/60'/0'/0/1",
          address,
        },
      ),
      {
        outcome: "derived",
        vaultId,
        index: 1,
        derivationPath: "m/44'/60'/0'/0/1",
        address,
      },
    );
    assert.throws(() =>
      decodeSeedAccountDerivationResult(
        { vaultId, index: 1 },
        {
          outcome: "derived",
          vaultId,
          index: 1,
          derivationPath: "m/44'/60'/0'/0/1",
          address: address.toLowerCase(),
        },
      ),
    );
  });

  test("accepts canonical private-key metadata without a path", () => {
    assert.doesNotThrow(() =>
      decodeCreatedSecretFlowResult("private-key", {
        ...SEED_RESULT,
        accountType: "private-key",
        derivationPath: null,
      }),
    );
  });

  test("recovers either canonical native account kind", () => {
    assert.deepEqual(decodeRecoveredSecretFlowResult(SEED_RESULT), SEED_RESULT);
    assert.doesNotThrow(() =>
      decodeRecoveredSecretFlowResult({
        ...SEED_RESULT,
        accountType: "private-key",
        derivationPath: null,
      }),
    );
    assert.throws(() =>
      decodeRecoveredSecretFlowResult({
        ...SEED_RESULT,
        accountType: "watch",
        derivationPath: null,
      }),
    );
  });

  test("accepts only sorted unique recoverable vault identifiers", () => {
    const first = "01".repeat(16);
    const second = "02".repeat(16);
    const decoded = decodeReconciliationResult({
      recoverableVaultIds: [first, second],
      pendingBackupVaultIds: [],
    });
    assert.deepEqual(decoded.recoverableVaultIds, [first, second]);
    assert.equal(Object.isFrozen(decoded.recoverableVaultIds), true);
    assert.throws(() =>
      decodeReconciliationResult({
        recoverableVaultIds: [second, first],
        pendingBackupVaultIds: [],
      }),
    );
    assert.throws(() =>
      decodeReconciliationResult({
        recoverableVaultIds: [first, first],
        pendingBackupVaultIds: [],
      }),
    );
    assert.throws(() =>
      decodeReconciliationResult({
        recoverableVaultIds: [first],
        pendingBackupVaultIds: [],
        phrase: "must never cross the bridge",
      }),
    );
    assert.throws(() =>
      decodeReconciliationResult({
        recoverableVaultIds: [first],
        pendingBackupVaultIds: [first],
      }),
    );
    assert.throws(() =>
      decodeReconciliationResult({
        recoverableVaultIds: [],
        pendingBackupVaultIds: [second, first],
      }),
    );
  });

  test("canonicalizes and validates admitted vault provenance", () => {
    const first = "01".repeat(16);
    const second = "02".repeat(16);
    const firstAddress = `0x${"11".repeat(20)}`;
    const secondAddress = `0x${"22".repeat(20)}`;
    assert.deepEqual(
      normalizeVaultAdmissions([
        {
          vaultId: second,
          accountType: "private-key",
          address: secondAddress,
          derivationPath: null,
        },
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
      ]),
      [
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
        {
          vaultId: second,
          accountType: "private-key",
          address: secondAddress,
          derivationPath: null,
        },
      ],
    );
    assert.throws(() =>
      normalizeVaultAdmissions([
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
        {
          vaultId: first,
          accountType: "private-key",
          address: secondAddress,
          derivationPath: null,
        },
      ]),
    );
    assert.throws(() =>
      normalizeVaultAdmissions([
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
          phrase: "must never cross the bridge",
        } as never,
      ]),
    );
    assert.throws(() =>
      normalizeVaultAdmissions([
        {
          vaultId: first,
          accountType: "watch" as "seed",
          address: firstAddress,
          derivationPath: null,
        },
      ]),
    );
    assert.deepEqual(
      normalizeVaultAdmissions([
        {
          vaultId: first,
          accountType: "seed",
          address: secondAddress,
          derivationPath: "m/44'/60'/0'/0/1",
        },
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
      ]).map(({ address, derivationPath }) => ({ address, derivationPath })),
      [
        { address: firstAddress, derivationPath: "m/44'/60'/0'/0/0" },
        { address: secondAddress, derivationPath: "m/44'/60'/0'/0/1" },
      ],
    );
    assert.throws(() =>
      normalizeVaultAdmissions([
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
        {
          vaultId: first,
          accountType: "seed",
          address: secondAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
      ]),
    );
  });

  test("builds a canonical public-only reconciliation snapshot", () => {
    const first = "01".repeat(16);
    const second = "02".repeat(16);
    const firstAddress = `0x${"11".repeat(20)}`;
    const secondAddress = `0x${"22".repeat(20)}`;

    const snapshot = buildVaultReconciliationSnapshot(
      [
        {
          vaultId: second,
          accountType: "private-key",
          deleting: false,
          admittedSigners: [
            {
              vaultId: second,
              accountType: "private-key",
              address: secondAddress,
              derivationPath: null,
            },
          ],
        },
        {
          vaultId: first,
          accountType: "seed",
          deleting: false,
          admittedSigners: [
            {
              vaultId: first,
              accountType: "seed",
              address: firstAddress,
              derivationPath: "m/44'/60'/0'/0/0",
            },
          ],
        },
        {
          vaultId: "03".repeat(16),
          accountType: "seed",
          deleting: true,
          admittedSigners: [],
        },
      ],
      {
        vaultId: first,
        accountType: "seed",
        address: firstAddress,
        derivationPath: "m/44'/60'/0'/0/0",
      },
      SELECTED_CHAIN_AUTHORITY,
      [firstAddress, secondAddress],
    );

    assert.deepEqual(snapshot, {
      managedVaults: [
        {
          vaultId: first,
          accountType: "seed",
          deleting: false,
          admittedSigners: [
            {
              vaultId: first,
              accountType: "seed",
              address: firstAddress,
              derivationPath: "m/44'/60'/0'/0/0",
            },
          ],
        },
        {
          vaultId: second,
          accountType: "private-key",
          deleting: false,
          admittedSigners: [
            {
              vaultId: second,
              accountType: "private-key",
              address: secondAddress,
              derivationPath: null,
            },
          ],
        },
        {
          vaultId: "03".repeat(16),
          accountType: "seed",
          deleting: true,
          admittedSigners: [],
        },
      ],
      operationalSigners: [
        {
          vaultId: first,
          accountType: "seed",
          address: firstAddress,
          derivationPath: "m/44'/60'/0'/0/0",
        },
        {
          vaultId: second,
          accountType: "private-key",
          address: secondAddress,
          derivationPath: null,
        },
      ],
      selectedSigner: {
        vaultId: first,
        accountType: "seed",
        address: firstAddress,
        derivationPath: "m/44'/60'/0'/0/0",
      },
      preservedVaultIds: [first, second, "03".repeat(16)],
      deletingVaultIds: ["03".repeat(16)],
      occupiedAddresses: [firstAddress, secondAddress],
      selectedChainAuthority: SELECTED_CHAIN_AUTHORITY,
    });
    assert.equal(Object.isFrozen(snapshot), true);
    assert.equal(Object.isFrozen(snapshot.operationalSigners), true);
    assert.equal(Object.isFrozen(snapshot.preservedVaultIds), true);
    assert.equal(Object.isFrozen(snapshot.deletingVaultIds), true);
    assert.equal(Object.isFrozen(snapshot.occupiedAddresses), true);
  });

  test("preserves one vault id for multiple operational seed signers", () => {
    const vaultId = "01".repeat(16);
    const first = {
      vaultId,
      accountType: "seed" as const,
      address: `0x${"11".repeat(20)}`,
      derivationPath: "m/44'/60'/0'/0/0",
    };
    const second = {
      ...first,
      address: `0x${"22".repeat(20)}`,
      derivationPath: "m/44'/60'/0'/0/1",
    };

    const snapshot = buildVaultReconciliationSnapshot(
      [
        {
          vaultId,
          accountType: "seed",
          deleting: false,
          admittedSigners: [first, second],
        },
      ],
      second,
      SELECTED_CHAIN_AUTHORITY,
      [first.address, second.address],
    );

    assert.deepEqual(snapshot.preservedVaultIds, [vaultId]);
    assert.deepEqual(snapshot.selectedSigner, second);
  });

  test("omits private-key null paths from every nested native bridge record", () => {
    const signer = {
      vaultId: "05".repeat(16),
      accountType: "private-key" as const,
      address: `0x${"33".repeat(20)}`,
      derivationPath: null,
    };
    const encoded = encodeVaultReconciliationSnapshotForNative({
      managedVaults: [
        {
          vaultId: signer.vaultId,
          accountType: signer.accountType,
          deleting: false,
          admittedSigners: [signer],
        },
      ],
      operationalSigners: [signer],
      selectedSigner: signer,
      preservedVaultIds: [signer.vaultId],
      deletingVaultIds: [],
      occupiedAddresses: [signer.address],
      selectedChainAuthority: SELECTED_CHAIN_AUTHORITY,
    });

    assert.equal("derivationPath" in encoded.operationalSigners[0]!, false);
    assert.equal(
      "derivationPath" in encoded.managedVaults[0]!.admittedSigners[0]!,
      false,
    );
    assert.equal("derivationPath" in encoded.selectedSigner!, false);
    assert.equal(
      JSON.stringify(encoded).includes('"derivationPath":null'),
      false,
    );
  });

  test("preserves an active empty seed vault as managed inventory", () => {
    const vaultId = "04".repeat(16);
    const snapshot = buildVaultReconciliationSnapshot(
      [
        {
          vaultId,
          accountType: "seed",
          deleting: false,
          admittedSigners: [],
        },
      ],
      null,
      SELECTED_CHAIN_AUTHORITY,
      [],
    );
    assert.deepEqual(snapshot.operationalSigners, []);
    assert.deepEqual(snapshot.preservedVaultIds, [vaultId]);
    assert.equal(snapshot.managedVaults[0]?.deleting, false);
  });

  test("rejects malformed or contradictory reconciliation snapshots", () => {
    const signerVaultId = "01".repeat(16);
    const deletingVaultId = "02".repeat(16);
    const orphanVaultId = "03".repeat(16);
    const signer = {
      vaultId: signerVaultId,
      accountType: "seed" as const,
      address: `0x${"11".repeat(20)}`,
      derivationPath: "m/44'/60'/0'/0/0",
    };
    const valid = {
      managedVaults: [
        {
          vaultId: signerVaultId,
          accountType: "seed" as const,
          deleting: false,
          admittedSigners: [signer],
        },
        {
          vaultId: deletingVaultId,
          accountType: "seed" as const,
          deleting: true,
          admittedSigners: [],
        },
      ],
      operationalSigners: [signer],
      selectedSigner: signer,
      preservedVaultIds: [signerVaultId, deletingVaultId],
      deletingVaultIds: [deletingVaultId],
      occupiedAddresses: [signer.address],
      selectedChainAuthority: SELECTED_CHAIN_AUTHORITY,
    };

    assert.doesNotThrow(() => normalizeVaultReconciliationSnapshot(valid));
    assert.doesNotThrow(() =>
      normalizeVaultReconciliationSnapshot({ ...valid, selectedSigner: null }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        selectedSigner: {
          ...signer,
          address: `0x${"22".repeat(20)}`,
        },
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        recoveryPhrase: "must never cross the bridge",
      } as never),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        operationalSigners: "not an array",
      } as never),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        get operationalSigners() {
          throw new Error("must not be read");
        },
        preservedVaultIds: valid.preservedVaultIds,
        deletingVaultIds: valid.deletingVaultIds,
        selectedChainAuthority: valid.selectedChainAuthority,
      } as never),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        occupiedAddresses: [],
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        occupiedAddresses: [`0x${"22".repeat(20)}`, signer.address],
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        occupiedAddresses: [signer.address.toUpperCase()],
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        preservedVaultIds: [deletingVaultId],
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        deletingVaultIds: [orphanVaultId],
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        deletingVaultIds: [signerVaultId],
      }),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        operationalSigners: [],
        selectedSigner: null,
        preservedVaultIds: [orphanVaultId],
        deletingVaultIds: [],
        selectedChainAuthority: SELECTED_CHAIN_AUTHORITY,
      } as never),
    );
    assert.throws(() =>
      normalizeVaultReconciliationSnapshot({
        ...valid,
        preservedVaultIds: [signerVaultId, signerVaultId, deletingVaultId],
      }),
    );
    for (const selectedChainAuthority of [
      { chainId: "eip155:0", configFingerprint: `0x${"12".repeat(32)}` },
      { chainId: "eip155:01", configFingerprint: `0x${"12".repeat(32)}` },
      { chainId: "eip155:1", configFingerprint: `0x${"AB".repeat(32)}` },
      {
        chainId: "eip155:1",
        configFingerprint: `0x${"12".repeat(32)}`,
        extra: true,
      },
    ]) {
      assert.throws(() =>
        normalizeVaultReconciliationSnapshot({
          ...valid,
          selectedChainAuthority,
        } as never),
      );
    }
  });

  test("permits only terminal non-secret recovery outcomes", () => {
    assert.deepEqual(decodeRecoverySecretFlowResult({ outcome: "completed" }), {
      outcome: "completed",
    });
    assert.deepEqual(decodeRecoverySecretFlowResult({ outcome: "cancelled" }), {
      outcome: "cancelled",
    });
    assert.throws(() => decodeRecoverySecretFlowResult(SEED_RESULT));
    assert.throws(() =>
      decodeRecoverySecretFlowResult({
        outcome: "completed",
        recovery: "must never cross the bridge",
      } as { outcome: "completed" }),
    );
  });

  test("accepts only exact public vault-deletion outcomes", () => {
    assert.deepEqual(
      decodeVaultDeletionAuthorizationResult({ outcome: "authorized" }),
      { outcome: "authorized" },
    );
    assert.deepEqual(
      decodeVaultDeletionAuthorizationResult({ outcome: "cancelled" }),
      { outcome: "cancelled" },
    );
    assert.deepEqual(decodeVaultDeletionResult({ outcome: "completed" }), {
      outcome: "completed",
    });
    assert.throws(() =>
      decodeVaultDeletionAuthorizationResult({ outcome: "completed" }),
    );
    assert.throws(() => decodeVaultDeletionResult({ outcome: "cancelled" }));
    assert.throws(() =>
      decodeVaultDeletionResult({
        outcome: "completed",
        vaultId: "01".repeat(16),
      }),
    );
  });

  test("rejects noncanonical vault identifiers", () => {
    assert.doesNotThrow(() => assertVaultId("01".repeat(16)));
    assert.throws(() => assertVaultId("01".repeat(15)));
    assert.throws(() => assertVaultId("AB".repeat(16)));
  });
});
