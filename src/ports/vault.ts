import type { SimulatedBalanceChanges } from "../domain/rpcEvidence";
import type { AddressSafetyHint } from "../domain/addressSafety";
import type { SecretAccount } from "../domain/account";
import type { Eip712Review } from "../domain/eip712";
import type { Eip712V3CompatibilityReview } from "../domain/eip712V3Compatibility";
import type { PersonalSignReview } from "../domain/personalSign";
import type {
  ContractCallSigningAuthorization,
  ContractCallSigningRequest,
} from "../domain/contractCallExecution";
import type {
  NativeTransferSigningAuthorization,
  NativeTransferSigningRequest,
} from "../domain/nativeTransferExecution";
import type {
  Erc20TransferSigningAuthorization,
  Erc20TransferSigningRequest,
} from "../domain/erc20TransferExecution";
import type {
  Eip7702RevocationSigningAuthorization,
  Eip7702RevocationSigningRequest,
} from "../domain/eip7702Revocation";
import type {
  EarnWorkflowNativeResult,
  EarnWorkflowSigningRequest,
} from "../domain/earnWorkflowSigning";

export interface VaultStatus {
  readonly schemaVersion: 8;
  readonly implementation: "foundation-core-canary";
  readonly coreAbiVersion: 1;
  readonly coreSelfTestPassed: true;
  readonly locked: true;
  readonly walletCount: 0;
  readonly qualificationBuild: boolean;
  readonly canStoreSecrets: boolean;
  readonly canImportKeystore: boolean;
  readonly canDeriveSeedAccounts: boolean;
  readonly canSignPersonalMessage: boolean;
  readonly canSignEip712V3: boolean;
  readonly canSignEip712V4: boolean;
  readonly canSignNativeTransfer: boolean;
  readonly canEditEip1559Fees: boolean;
  readonly canSignContractCall: boolean;
  readonly canTransferErc20: boolean;
  readonly canRevokeEip7702: boolean;
  readonly canSignEip1559Replacement: boolean;
  readonly canSignSweepCall: boolean;
  readonly canExecuteWalletCalls: boolean;
  readonly canExecuteEarnWorkflow: boolean;
}

export interface VaultPort {
  getStatus(): Promise<VaultStatus>;
  reconcile(
    snapshot: VaultReconciliationSnapshot,
  ): Promise<VaultReconciliationResult>;
  lock(): Promise<void>;
}

export interface VaultAdmission {
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly address: string;
  readonly derivationPath: string | null;
}

/** Complete public child inventory for a public SQLite-managed vault. */
export interface VaultManagedInventory {
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly deleting: boolean;
  /** Includes pending-deletion children; operational signer authority does not. */
  readonly admittedSigners: readonly VaultAdmission[];
}

export interface VaultSelectedChainAuthority {
  readonly chainId: `eip155:${string}`;
  readonly configFingerprint: `0x${string}`;
}

/**
 * Public inventory supplied to the native vault maintenance boundary.
 *
 * `managedVaults` is the complete public SQLite-managed inventory. It lets
 * native maintenance distinguish an active empty seed vault from an
 * unadmitted native artifact. `operationalSigners` is exactly the active,
 * non-deleting subset; no secret or recovery material belongs here.
 */
export interface VaultReconciliationSnapshot {
  readonly managedVaults: readonly VaultManagedInventory[];
  readonly operationalSigners: readonly VaultAdmission[];
  /** Exact currently selected local signer; NULL when selection is watch-only or absent. */
  readonly selectedSigner: VaultAdmission | null;
  readonly preservedVaultIds: readonly string[];
  readonly deletingVaultIds: readonly string[];
  /** Exact sorted unique lowercase addresses of every live SQLite account, including watch-only. */
  readonly occupiedAddresses: readonly string[];
  readonly selectedChainAuthority: VaultSelectedChainAuthority;
}

export interface VaultReconciliationResult {
  readonly recoverableVaultIds: readonly string[];
  readonly pendingBackupVaultIds: readonly string[];
}

export type NativeSecretFlowResult =
  | {
      readonly outcome: "created";
      readonly vaultId: string;
      readonly accountType: "seed" | "private-key";
      readonly address: string;
      readonly derivationPath: string | null;
    }
  | { readonly outcome: "authorized" | "completed" | "cancelled" };

export interface NativeVaultDeletionResult {
  readonly outcome: "completed";
}

export interface NativeSecretFlowPort {
  createSeed(wordCount: 12 | 24): Promise<NativeSecretFlowResult>;
  createPrivateKey(): Promise<NativeSecretFlowResult>;
  importMnemonic(): Promise<NativeSecretFlowResult>;
  importPrivateKey(): Promise<NativeSecretFlowResult>;
  importKeystore(): Promise<NativeSecretFlowResult>;
  recoverInterrupted(vaultId: string): Promise<NativeSecretFlowResult>;
  revealMnemonic(vaultId: string): Promise<NativeSecretFlowResult>;
  revealPrivateKey(vaultId: string): Promise<NativeSecretFlowResult>;
  verifySeedBackup(vaultId: string): Promise<NativeSecretFlowResult>;
  authorizeVaultDeletion(vaultId: string): Promise<NativeSecretFlowResult>;
  deleteAuthorizedVault(vaultId: string): Promise<NativeVaultDeletionResult>;
}

export interface NativeSeedAccountDerivationRequest {
  readonly vaultId: string;
  /** BIP-32 child index, constrained to 0 through 99 by the adapter. */
  readonly index: number;
}

export type NativeSeedAccountDerivationResult =
  | {
      readonly outcome: "derived";
      readonly vaultId: string;
      readonly index: number;
      readonly derivationPath: string;
      readonly address: string;
    }
  | { readonly outcome: "cancelled" };

/** Derivation accepts only an existing vault id and bounded child index. */
export interface NativeSeedAccountDerivationPort {
  deriveSeedAccount(
    request: NativeSeedAccountDerivationRequest,
  ): Promise<NativeSeedAccountDerivationResult>;
}

export type NativeSigningResult =
  | {
      readonly outcome: "signed";
      readonly identity: string;
      readonly signature: string;
    }
  | {
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    };

export type NativePersonalSignResult = NativeSigningResult;
export type NativeEip712V4SignResult = NativeSigningResult;

export type NativeEip712V3SignResult =
  | {
      readonly outcome: "signed";
      readonly identity: string;
      readonly inputCommitment: `0x${string}`;
      readonly digest: `0x${string}`;
      readonly signature: `0x${string}`;
      readonly signer: string;
    }
  | {
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    };

export interface NativeSigningFlowPort {
  personalSign(
    account: SecretAccount,
    review: PersonalSignReview,
  ): Promise<NativePersonalSignResult>;
  eip712V4(
    account: SecretAccount,
    review: Eip712Review,
  ): Promise<NativeEip712V4SignResult>;
  /** Frozen native legacy-V3 port; transport composition remains intentionally separate. */
  eip712V3(
    account: SecretAccount,
    review: Eip712V3CompatibilityReview,
  ): Promise<NativeEip712V3SignResult>;
  /** Idempotently interrupts only the native V3 review with this exact identity. */
  cancelEip712V3(identity: string): Promise<void>;
}

/** Dormant local-transfer signer. A signed result still has no broadcast authority. */
export interface NativeTransferSigningFlowPort {
  readonly showsAddressSafety?: boolean;
  nativeTransfer(
    request: NativeTransferSigningRequest,
    recipientCodeHash?: string,
    addressSafety?: readonly AddressSafetyHint[],
  ): Promise<NativeTransferSigningAuthorization>;
  /** Idempotently interrupts only this transaction review. */
  cancelNativeTransfer?(operationId: string): Promise<void>;
}

/** Dormant single-contract-call signer. Signed evidence grants no submission authority. */
export interface ContractCallSigningFlowPort {
  readonly showsBalancePreview?: boolean;
  readonly showsAddressSafety?: boolean;
  contractCall(
    request: ContractCallSigningRequest,
    balanceChanges?: SimulatedBalanceChanges,
    addressSafety?: readonly AddressSafetyHint[],
  ): Promise<ContractCallSigningAuthorization>;
  cancelContractCall?(operationId: string): Promise<void>;
}

/** Exact ERC-20 transfer signer. Signed evidence still grants no submission authority. */
export interface Erc20TransferSigningFlowPort {
  readonly showsAddressSafety?: boolean;
  erc20Transfer(
    request: Erc20TransferSigningRequest,
    addressSafety?: readonly AddressSafetyHint[],
  ): Promise<Erc20TransferSigningAuthorization>;
  cancelErc20Transfer?(operationId: string): Promise<void>;
}

/** Exact type-4 selected-account self-revocation signer. */
export interface Eip7702RevocationSigningFlowPort {
  eip7702Revocation(
    request: Eip7702RevocationSigningRequest,
  ): Promise<Eip7702RevocationSigningAuthorization>;
}

/** Fixed-catalog Earn signer. The outer workflow never grants broadcast authority. */
export interface EarnWorkflowSigningFlowPort {
  earnWorkflow(
    request: EarnWorkflowSigningRequest,
  ): Promise<EarnWorkflowNativeResult>;
  /** Idempotently interrupts only the matching fixed-catalog Earn review. */
  cancelEarnWorkflow(operationId: string): Promise<void>;
}
