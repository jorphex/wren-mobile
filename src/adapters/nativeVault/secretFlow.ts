import type {
  NativeSecretFlowResult,
  NativeSeedAccountDerivationRequest,
  NativeSeedAccountDerivationResult,
  NativeVaultDeletionResult,
  VaultAdmission,
  VaultManagedInventory,
  VaultReconciliationSnapshot,
  VaultReconciliationResult,
  VaultSelectedChainAuthority,
} from "../../ports/vault";
import { getAddress } from "ethers";

import { createSecretAccount } from "../../domain/account";
import {
  seedAccountDerivationFromIndex,
  seedAccountDerivationFromPath,
} from "../../domain/seedAccountDerivation";

const DEFAULT_EVM_DERIVATION_PATH = "m/44'/60'/0'/0/0";

export function decodeSeedAccountDerivationResult(
  request: NativeSeedAccountDerivationRequest,
  candidate: unknown,
): NativeSeedAccountDerivationResult {
  assertVaultId(request.vaultId);
  const expectedDerivation = seedAccountDerivationFromIndex(request.index);
  const result = asRecord(candidate);
  if (result.outcome === "cancelled") {
    assertExactKeys(result, ["outcome"]);
    return Object.freeze({ outcome: "cancelled" });
  }
  if (result.outcome !== "derived") {
    throw new Error("Native vault returned an invalid seed derivation result");
  }
  assertExactKeys(result, [
    "address",
    "derivationPath",
    "index",
    "outcome",
    "vaultId",
  ]);
  if (result.vaultId !== request.vaultId || result.index !== request.index) {
    throw new Error("Native vault returned drifted seed derivation metadata");
  }
  if (result.derivationPath !== expectedDerivation.derivationPath) {
    throw new Error("Native vault returned an invalid seed derivation path");
  }
  if (!isCanonicalEvmAddress(result.address)) {
    throw new Error("Native vault returned an invalid address");
  }
  return Object.freeze({
    outcome: "derived",
    vaultId: request.vaultId,
    index: request.index,
    derivationPath: expectedDerivation.derivationPath,
    address: result.address,
  });
}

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
 */
export function normalizeVaultReconciliationSnapshot(
  candidate: VaultReconciliationSnapshot,
): VaultReconciliationSnapshot {
  const snapshot = asRecord(candidate);
  assertExactKeys(snapshot, [
    "deletingVaultIds",
    "managedVaults",
    "occupiedAddresses",
    "operationalSigners",
    "preservedVaultIds",
    "selectedChainAuthority",
    "selectedSigner",
  ]);
  if (!Array.isArray(snapshot.operationalSigners)) {
    throw new Error("Invalid operational signer inventory");
  }
  if (!Array.isArray(snapshot.managedVaults)) {
    throw new Error("Invalid managed vault inventory");
  }
  if (!Array.isArray(snapshot.preservedVaultIds)) {
    throw new Error("Invalid preserved vault inventory");
  }
  if (!Array.isArray(snapshot.deletingVaultIds)) {
    throw new Error("Invalid deleting vault inventory");
  }
  if (!Array.isArray(snapshot.occupiedAddresses)) {
    throw new Error("Invalid occupied address inventory");
  }

  const managedVaults = normalizeManagedVaultInventories(
    snapshot.managedVaults as readonly VaultManagedInventory[],
  );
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
  const occupiedAddresses = normalizeOccupiedAddresses(
    snapshot.occupiedAddresses,
  );
  const selectedChainAuthority = normalizeSelectedChainAuthority(
    snapshot.selectedChainAuthority,
  );
  const expectedOperationalSigners = normalizeVaultAdmissions(
    managedVaults.flatMap((vault) =>
      vault.deleting ? [] : vault.admittedSigners,
    ),
  );
  const signerVaultIds = new Set(
    expectedOperationalSigners.map((signer) => signer.vaultId),
  );
  const preservedVaultIdSet = new Set(preservedVaultIds);
  const managedVaultIdSet = new Set(
    managedVaults.map((vault) => vault.vaultId),
  );
  const occupiedAddressSet = new Set(occupiedAddresses);

  if (!sameVaultAdmissions(operationalSigners, expectedOperationalSigners)) {
    throw new Error(
      "Operational signer inventory does not match managed vaults",
    );
  }
  if (
    managedVaults.some((vault) =>
      vault.admittedSigners.some(
        (signer) => !occupiedAddressSet.has(signer.address),
      ),
    )
  ) {
    throw new Error("Managed signer is missing from occupied addresses");
  }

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

  if (
    preservedVaultIds.length !== managedVaults.length ||
    preservedVaultIds.some((vaultId) => !managedVaultIdSet.has(vaultId))
  ) {
    throw new Error("Preserved vault inventory does not match managed vaults");
  }
  if (
    deletingVaultIds.length !==
      managedVaults.filter((vault) => vault.deleting).length ||
    deletingVaultIds.some(
      (vaultId) =>
        !managedVaults.find((vault) => vault.vaultId === vaultId)?.deleting,
    )
  ) {
    throw new Error("Deleting vault inventory does not match managed vaults");
  }
  if (deletingVaultIds.some((vaultId) => signerVaultIds.has(vaultId))) {
    throw new Error("Deleting vault has operational signers");
  }
  return Object.freeze({
    managedVaults,
    operationalSigners,
    selectedSigner,
    preservedVaultIds,
    deletingVaultIds,
    occupiedAddresses,
    selectedChainAuthority,
  });
}

/**
 * Encodes the validated public inventory for the native-module bridge.
 *
 * Expo's Android map converter cannot carry a nested JavaScript `null` as an
 * `Any` value. Private-key signers therefore omit `derivationPath`; native
 * parsers require that exact absence, while seed signers still require a path.
 */
export function encodeVaultReconciliationSnapshotForNative(
  candidate: VaultReconciliationSnapshot,
) {
  const snapshot = normalizeVaultReconciliationSnapshot(candidate);
  const signer = (admission: VaultAdmission) => {
    const encoded = {
      vaultId: admission.vaultId,
      accountType: admission.accountType,
      address: admission.address,
    };
    return admission.derivationPath === null
      ? Object.freeze(encoded)
      : Object.freeze({
          ...encoded,
          derivationPath: admission.derivationPath,
        });
  };
  return Object.freeze({
    ...snapshot,
    managedVaults: snapshot.managedVaults.map((vault) =>
      Object.freeze({
        ...vault,
        admittedSigners: vault.admittedSigners.map(signer),
      }),
    ),
    operationalSigners: snapshot.operationalSigners.map(signer),
    selectedSigner:
      snapshot.selectedSigner === null ? null : signer(snapshot.selectedSigner),
  });
}

/**
 * Builds the narrow current milestone snapshot. A later SQLite maintenance
 * inventory can provide `deletingVaultIds` without granting callers a way to
 * declare signerless active vaults.
 */
export function buildVaultReconciliationSnapshot(
  managedVaults: readonly VaultManagedInventory[],
  selectedSigner: VaultAdmission | null,
  selectedChainAuthority: VaultSelectedChainAuthority,
  occupiedAddresses: readonly string[],
): VaultReconciliationSnapshot {
  const normalizedManagedVaults =
    normalizeManagedVaultInventories(managedVaults);
  const operationalSigners = normalizeVaultAdmissions(
    normalizedManagedVaults.flatMap((vault) =>
      vault.deleting ? [] : vault.admittedSigners,
    ),
  );
  const preservedVaultIds = normalizedManagedVaults.map(
    (vault) => vault.vaultId,
  );
  const deletingVaultIds = normalizedManagedVaults
    .filter((vault) => vault.deleting)
    .map((vault) => vault.vaultId);
  return normalizeVaultReconciliationSnapshot({
    managedVaults: normalizedManagedVaults,
    operationalSigners,
    selectedSigner,
    preservedVaultIds,
    deletingVaultIds,
    occupiedAddresses,
    selectedChainAuthority,
  });
}

function normalizeOccupiedAddresses(
  candidate: readonly unknown[],
): readonly string[] {
  if (candidate.length > 4_096) {
    throw new Error("Occupied address inventory exceeds capacity");
  }
  const addresses = candidate.map((address) => {
    if (typeof address !== "string" || !/^0x[0-9a-f]{40}$/.test(address)) {
      throw new Error("Invalid occupied address");
    }
    return address;
  });
  if (
    addresses.some(
      (address, index) => index > 0 && address <= addresses[index - 1]!,
    )
  ) {
    throw new Error("Occupied addresses are not canonical");
  }
  return Object.freeze(addresses);
}

function isCanonicalEvmAddress(candidate: unknown): candidate is string {
  if (typeof candidate !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(candidate)) {
    return false;
  }
  try {
    return getAddress(candidate) === candidate;
  } catch {
    return false;
  }
}

function normalizeManagedVaultInventories(
  inventories: readonly VaultManagedInventory[],
): readonly VaultManagedInventory[] {
  const normalized = inventories.map((inventory) => {
    const candidate = asRecord(inventory);
    assertExactKeys(candidate, [
      "accountType",
      "admittedSigners",
      "deleting",
      "vaultId",
    ]);
    if (typeof candidate.vaultId !== "string") {
      throw new Error("Invalid managed vault identifier");
    }
    const vaultId = candidate.vaultId;
    assertVaultId(vaultId);
    if (
      candidate.accountType !== "seed" &&
      candidate.accountType !== "private-key"
    ) {
      throw new Error("Invalid managed vault account type");
    }
    if (typeof candidate.deleting !== "boolean") {
      throw new Error("Invalid managed vault deletion state");
    }
    if (!Array.isArray(candidate.admittedSigners)) {
      throw new Error("Invalid managed vault signer inventory");
    }
    const admittedSigners = normalizeVaultAdmissions(
      candidate.admittedSigners as readonly VaultAdmission[],
    );
    if (
      admittedSigners.some(
        (signer) =>
          signer.vaultId !== vaultId ||
          signer.accountType !== candidate.accountType,
      )
    ) {
      throw new Error("Managed vault signer identity mismatch");
    }
    if (
      candidate.accountType === "private-key" &&
      admittedSigners.length !== 1
    ) {
      throw new Error("Private-key vault must admit exactly one signer");
    }
    if (
      candidate.accountType === "seed" &&
      admittedSigners.some((signer) => {
        try {
          return (
            seedAccountDerivationFromPath(signer.derivationPath ?? "").index >
            99
          );
        } catch {
          return true;
        }
      })
    ) {
      throw new Error("Managed seed vault has an unsupported signer path");
    }
    return Object.freeze({
      vaultId,
      accountType: candidate.accountType,
      deleting: candidate.deleting,
      admittedSigners,
    });
  });
  normalized.sort((left, right) => left.vaultId.localeCompare(right.vaultId));
  if (
    normalized.some(
      (vault, index) => vault.vaultId === normalized[index - 1]?.vaultId,
    )
  ) {
    throw new Error("Duplicate managed vault identifier");
  }
  return Object.freeze(normalized);
}

function sameVaultAdmissions(
  left: readonly VaultAdmission[],
  right: readonly VaultAdmission[],
): boolean {
  return (
    left.length === right.length &&
    left.every((entry, index) => sameVaultAdmission(entry, right[index]!))
  );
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
