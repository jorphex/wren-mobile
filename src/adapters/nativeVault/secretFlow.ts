import type {
  NativeSecretFlowResult,
  NativeVaultDeletionResult,
  VaultAdmission,
  VaultReconciliationSnapshot,
  VaultReconciliationResult,
  VaultSelectedChainAuthority,
} from "../../ports/vault";
import { createSecretAccount } from "../../domain/account";

const DEFAULT_EVM_DERIVATION_PATH = "m/44'/60'/0'/0/0";

export function decodeCreatedSecretFlowResult(
  expectedType: "seed" | "private-key",
  candidate: unknown,
): NativeSecretFlowResult {
  const result = asRecord(candidate);
  if (result.outcome === "cancelled") {
    assertExactKeys(result, ["outcome"]);
    return Object.freeze({ outcome: "cancelled" });
  }
  if (result.outcome !== "created") {
    throw new Error("Native vault returned an invalid creation result");
  }
  assertExactKeys(result, [
    "accountType",
    "address",
    "derivationPath",
    "outcome",
    "vaultId",
  ]);
  if (typeof result.vaultId !== "string") {
    throw new Error("Native vault returned an invalid vault identifier");
  }
  assertVaultId(result.vaultId);
  if (result.accountType !== expectedType) {
    throw new Error("Native vault returned an unexpected account type");
  }
  if (
    typeof result.address !== "string" ||
    !/^0x[0-9a-f]{40}$/.test(result.address)
  ) {
    throw new Error("Native vault returned an invalid address");
  }
  const expectedPath =
    expectedType === "seed" ? DEFAULT_EVM_DERIVATION_PATH : null;
  if (result.derivationPath !== expectedPath) {
    throw new Error("Native vault returned an invalid derivation path");
  }
  return Object.freeze({
    outcome: "created",
    vaultId: result.vaultId,
    accountType: expectedType,
    address: result.address,
    derivationPath: expectedPath,
  });
}

export function decodeRecoverySecretFlowResult(
  candidate: unknown,
): NativeSecretFlowResult {
  const result = asRecord(candidate);
  if (result.outcome !== "completed" && result.outcome !== "cancelled") {
    throw new Error("Native vault returned an invalid recovery result");
  }
  assertExactKeys(result, ["outcome"]);
  return Object.freeze({ outcome: result.outcome });
}

export function decodeVaultDeletionAuthorizationResult(
  candidate: unknown,
): NativeSecretFlowResult {
  const result = asRecord(candidate);
  if (result.outcome !== "authorized" && result.outcome !== "cancelled") {
    throw new Error("Native vault returned an invalid deletion authorization");
  }
  assertExactKeys(result, ["outcome"]);
  return Object.freeze({ outcome: result.outcome });
}

export function decodeVaultDeletionResult(
  candidate: unknown,
): NativeVaultDeletionResult {
  const result = asRecord(candidate);
  if (result.outcome !== "completed") {
    throw new Error("Native vault returned an invalid deletion result");
  }
  assertExactKeys(result, ["outcome"]);
  return Object.freeze({ outcome: "completed" });
}

export function decodeRecoveredSecretFlowResult(
  candidate: unknown,
): NativeSecretFlowResult {
  const result = asRecord(candidate);
  if (result.outcome === "cancelled") {
    assertExactKeys(result, ["outcome"]);
    return Object.freeze({ outcome: "cancelled" });
  }
  if (result.accountType !== "seed" && result.accountType !== "private-key") {
    throw new Error("Native vault returned an invalid recovered account type");
  }
  return decodeCreatedSecretFlowResult(result.accountType, result);
}

export function decodeReconciliationResult(
  candidate: unknown,
): VaultReconciliationResult {
  const result = asRecord(candidate);
  assertExactKeys(result, ["pendingBackupVaultIds", "recoverableVaultIds"]);
  if (!Array.isArray(result.recoverableVaultIds)) {
    throw new Error("Native vault returned an invalid reconciliation result");
  }
  const recoverableVaultIds = decodeCanonicalVaultIds(
    result.recoverableVaultIds,
    "recoverable",
  );
  if (!Array.isArray(result.pendingBackupVaultIds)) {
    throw new Error("Native vault returned invalid pending backups");
  }
  const pendingBackupVaultIds = decodeCanonicalVaultIds(
    result.pendingBackupVaultIds,
    "pending backup",
  );
  const recoverable = new Set(recoverableVaultIds);
  if (pendingBackupVaultIds.some((vaultId) => recoverable.has(vaultId))) {
    throw new Error("Native vault returned contradictory vault state");
  }
  return Object.freeze({ recoverableVaultIds, pendingBackupVaultIds });
}

function decodeCanonicalVaultIds(
  candidate: readonly unknown[],
  label: string,
): readonly string[] {
  const vaultIds = candidate.map((vaultId) => {
    if (typeof vaultId !== "string") {
      throw new Error(`Native vault returned an invalid ${label} vault`);
    }
    assertVaultId(vaultId);
    return vaultId;
  });
  if (
    vaultIds.some(
      (vaultId, index) => index > 0 && vaultId <= vaultIds[index - 1]!,
    )
  ) {
    throw new Error(`Native vault returned noncanonical ${label} vaults`);
  }
  return Object.freeze(vaultIds);
}

export function normalizeVaultAdmissions(
  admittedVaults: readonly VaultAdmission[],
): readonly VaultAdmission[] {
  const normalized = admittedVaults.map((admission) => {
    assertExactKeys(admission, [
      "accountType",
      "address",
      "derivationPath",
      "vaultId",
    ]);
    if (
      admission.accountType !== "seed" &&
      admission.accountType !== "private-key"
    ) {
      throw new Error("Invalid admitted vault account type");
    }
    const account = createSecretAccount({
      type: admission.accountType,
      address: admission.address,
      vaultId: admission.vaultId,
      derivationPath: admission.derivationPath,
    });
    return Object.freeze({
      vaultId: account.vaultId,
      accountType: account.type,
      address: account.address.toLowerCase(),
      derivationPath: account.derivationPath,
    });
  });
  normalized.sort(
    (left, right) =>
      left.vaultId.localeCompare(right.vaultId) ||
      (left.derivationPath ?? "").localeCompare(right.derivationPath ?? "") ||
      left.address.localeCompare(right.address),
  );
  for (let start = 0; start < normalized.length;) {
    let end = start + 1;
    while (
      end < normalized.length &&
      normalized[end]!.vaultId === normalized[start]!.vaultId
    ) {
      end += 1;
    }
    const group = normalized.slice(start, end);
    const accountType = group[0]!.accountType;
    if (group.some((entry) => entry.accountType !== accountType)) {
      throw new Error("Conflicting admitted vault account types");
    }
    if (accountType === "private-key" && group.length !== 1) {
      throw new Error("Private-key vault must admit exactly one signer");
    }
    if (
      new Set(group.map((entry) => entry.address)).size !== group.length ||
      new Set(group.map((entry) => entry.derivationPath)).size !== group.length
    ) {
      throw new Error("Conflicting admitted vault signer");
    }
    start = end;
  }
  return Object.freeze(normalized);
}

/**
 * Produces the only public inventory accepted by native vault maintenance.
 * Active vaults are deliberately inferred from operational signers; this
 * milestone has no separate, signerless active-vault state.
 */
export function normalizeVaultReconciliationSnapshot(
  candidate: VaultReconciliationSnapshot,
): VaultReconciliationSnapshot {
  const snapshot = asRecord(candidate);
  assertExactKeys(snapshot, [
    "deletingVaultIds",
    "operationalSigners",
    "preservedVaultIds",
    "selectedChainAuthority",
    "selectedSigner",
  ]);
  if (!Array.isArray(snapshot.operationalSigners)) {
    throw new Error("Invalid operational signer inventory");
  }
  if (!Array.isArray(snapshot.preservedVaultIds)) {
    throw new Error("Invalid preserved vault inventory");
  }
  if (!Array.isArray(snapshot.deletingVaultIds)) {
    throw new Error("Invalid deleting vault inventory");
  }

  const operationalSigners = normalizeVaultAdmissions(
    snapshot.operationalSigners as readonly VaultAdmission[],
  );
  const selectedSigner =
    snapshot.selectedSigner === null
      ? null
      : normalizeVaultAdmissions([
          snapshot.selectedSigner as VaultAdmission,
        ])[0]!;
  const preservedVaultIds = normalizeInputVaultIds(
    snapshot.preservedVaultIds,
    "preserved",
  );
  const deletingVaultIds = normalizeInputVaultIds(
    snapshot.deletingVaultIds,
    "deleting",
  );
  const selectedChainAuthority = normalizeSelectedChainAuthority(
    snapshot.selectedChainAuthority,
  );
  const signerVaultIds = new Set(
    operationalSigners.map((signer) => signer.vaultId),
  );
  const preservedVaultIdSet = new Set(preservedVaultIds);
  const deletingVaultIdSet = new Set(deletingVaultIds);

  if (
    selectedSigner !== null &&
    !operationalSigners.some((signer) =>
      sameVaultAdmission(signer, selectedSigner),
    )
  ) {
    throw new Error("Selected signer is not operational");
  }

  if (
    [...signerVaultIds].some((vaultId) => !preservedVaultIdSet.has(vaultId))
  ) {
    throw new Error("Operational signer vault is not preserved");
  }
  if (deletingVaultIds.some((vaultId) => !preservedVaultIdSet.has(vaultId))) {
    throw new Error("Deleting vault is not preserved");
  }
  if (deletingVaultIds.some((vaultId) => signerVaultIds.has(vaultId))) {
    throw new Error("Deleting vault has operational signers");
  }
  if (
    preservedVaultIds.some(
      (vaultId) =>
        !signerVaultIds.has(vaultId) && !deletingVaultIdSet.has(vaultId),
    )
  ) {
    throw new Error("Active vault must have an operational signer");
  }

  return Object.freeze({
    operationalSigners,
    selectedSigner,
    preservedVaultIds,
    deletingVaultIds,
    selectedChainAuthority,
  });
}

/**
 * Builds the narrow current milestone snapshot. A later SQLite maintenance
 * inventory can provide `deletingVaultIds` without granting callers a way to
 * declare signerless active vaults.
 */
export function buildVaultReconciliationSnapshot(
  operationalSigners: readonly VaultAdmission[],
  selectedSigner: VaultAdmission | null,
  selectedChainAuthority: VaultSelectedChainAuthority,
  deletingVaultIds: readonly string[] = [],
): VaultReconciliationSnapshot {
  const normalizedSigners = normalizeVaultAdmissions(operationalSigners);
  const normalizedDeletingVaultIds = normalizeInputVaultIds(
    deletingVaultIds,
    "deleting",
  );
  const signerVaultIds = [
    ...new Set(normalizedSigners.map((signer) => signer.vaultId)),
  ];
  const signerVaultIdSet = new Set(signerVaultIds);
  if (normalizedDeletingVaultIds.some((id) => signerVaultIdSet.has(id))) {
    throw new Error("Deleting vault has operational signers");
  }
  return normalizeVaultReconciliationSnapshot({
    operationalSigners: normalizedSigners,
    selectedSigner,
    preservedVaultIds: [...signerVaultIds, ...normalizedDeletingVaultIds],
    deletingVaultIds: normalizedDeletingVaultIds,
    selectedChainAuthority,
  });
}

function sameVaultAdmission(left: VaultAdmission, right: VaultAdmission) {
  return (
    left.vaultId === right.vaultId &&
    left.accountType === right.accountType &&
    left.address === right.address &&
    left.derivationPath === right.derivationPath
  );
}

function normalizeSelectedChainAuthority(
  candidate: unknown,
): VaultSelectedChainAuthority {
  const value = asRecord(candidate);
  assertExactKeys(value, ["chainId", "configFingerprint"]);
  if (
    typeof value.chainId !== "string" ||
    value.chainId.length < 8 ||
    value.chainId.length > 85 ||
    !/^eip155:[1-9][0-9]*$/.test(value.chainId) ||
    typeof value.configFingerprint !== "string" ||
    value.configFingerprint.length !== 66 ||
    !/^0x[0-9a-f]{64}$/.test(value.configFingerprint)
  ) {
    throw new Error("Invalid selected chain authority");
  }
  return Object.freeze({
    chainId: value.chainId as `eip155:${string}`,
    configFingerprint: value.configFingerprint as `0x${string}`,
  });
}

function normalizeInputVaultIds(
  candidate: readonly unknown[],
  label: string,
): readonly string[] {
  const vaultIds = candidate.map((vaultId) => {
    if (typeof vaultId !== "string") {
      throw new Error(`Invalid ${label} vault identifier`);
    }
    assertVaultId(vaultId);
    return vaultId;
  });
  vaultIds.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  if (vaultIds.some((vaultId, index) => vaultId === vaultIds[index - 1])) {
    throw new Error(`Duplicate ${label} vault identifier`);
  }
  return Object.freeze(vaultIds);
}

function assertExactKeys(candidate: object, expected: readonly string[]) {
  const actual = Object.getOwnPropertyNames(candidate).sort();
  if (
    actual.length !== expected.length ||
    actual.some((key, index) => key !== expected[index]) ||
    Object.getOwnPropertySymbols(candidate).length !== 0 ||
    actual.some((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
      return !descriptor || !("value" in descriptor) || !descriptor.enumerable;
    })
  ) {
    throw new Error("Native vault returned unexpected result fields");
  }
}

function asRecord(candidate: unknown): Record<string, unknown> {
  if (
    candidate === null ||
    typeof candidate !== "object" ||
    Array.isArray(candidate) ||
    Object.getPrototypeOf(candidate) !== Object.prototype
  ) {
    throw new Error("Native vault returned an invalid result");
  }
  return candidate as Record<string, unknown>;
}

export function assertVaultId(vaultId: string) {
  if (!/^[0-9a-f]{32}$/.test(vaultId)) {
    throw new Error("Invalid vault identifier");
  }
}
