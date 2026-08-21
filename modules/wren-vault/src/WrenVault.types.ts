import type {
  Erc20TransferSigningAuthorization as DomainErc20TransferSigningAuthorization,
  Erc20TransferSigningRequest as DomainErc20TransferSigningRequest,
} from "../../../src/domain/erc20TransferExecution";
import type {
  Eip7702RevocationSigningAuthorization as DomainEip7702RevocationSigningAuthorization,
  Eip7702RevocationSigningRequest as DomainEip7702RevocationSigningRequest,
} from "../../../src/domain/eip7702Revocation";
import type {
  EarnWorkflowNativeResult as DomainEarnWorkflowNativeResult,
  EarnWorkflowSigningRequest as DomainEarnWorkflowSigningRequest,
} from "../../../src/domain/earnWorkflowSigning";
import type {
  SignNextWalletCallRequest as DomainSignNextWalletCallRequest,
  SignNextWalletCallResult as DomainSignNextWalletCallResult,
  WalletCallBundleReviewRequest as DomainWalletCallBundleReviewRequest,
  WalletCallBundleReviewResult as DomainWalletCallBundleReviewResult,
  WalletCallNativeCall as DomainWalletCallNativeCall,
  WalletCallNativeCalls as DomainWalletCallNativeCalls,
} from "../../../src/domain/walletCallNative";

export interface WrenVaultStatus {
  readonly schemaVersion: 3;
  readonly implementation: "foundation-core-canary";
  readonly coreAbiVersion: 1;
  readonly coreSelfTestPassed: true;
  readonly locked: true;
  readonly walletCount: 0;
  readonly qualificationBuild: boolean;
  readonly canStoreSecrets: boolean;
  readonly canDeriveSeedAccounts: boolean;
  readonly canSignPersonalMessage: boolean;
  readonly canSignEip712V4: boolean;
  readonly canSignNativeTransfer: boolean;
  readonly canSignContractCall: boolean;
  readonly canTransferErc20: boolean;
  readonly canRevokeEip7702: boolean;
  readonly canExecuteWalletCalls: boolean;
  readonly canExecuteEarnWorkflow: boolean;
}

export type WrenVaultSecretFlowRequest =
  | { readonly kind: "createSeed"; readonly wordCount: 12 | 24 }
  | {
      readonly kind: "createPrivateKey" | "importMnemonic" | "importPrivateKey";
    }
  | {
      readonly kind:
        | "recoverInterrupted"
        | "revealMnemonic"
        | "revealPrivateKey"
        | "verifySeedBackup"
        | "deleteVault";
      readonly vaultId: string;
    };

export interface WrenVaultReconciliationResult {
  readonly recoverableVaultIds: readonly string[];
  readonly pendingBackupVaultIds: readonly string[];
}

export interface WrenVaultAdmission {
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly address: string;
  readonly derivationPath: string | null;
}

/** Complete public child inventory for one SQLite-managed native vault. */
export interface WrenVaultManagedInventory {
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly deleting: boolean;
  readonly admittedSigners: readonly WrenVaultAdmission[];
}

/** Public-only maintenance inventory; it must never contain key material. */
export interface WrenVaultReconciliationSnapshot {
  readonly managedVaults: readonly WrenVaultManagedInventory[];
  readonly operationalSigners: readonly WrenVaultAdmission[];
  readonly selectedSigner: WrenVaultAdmission | null;
  readonly preservedVaultIds: readonly string[];
  readonly deletingVaultIds: readonly string[];
  readonly selectedChainAuthority: Readonly<{
    readonly chainId: `eip155:${string}`;
    readonly configFingerprint: `0x${string}`;
  }>;
}

/** No arbitrary path or address crosses this bridge. */
export interface WrenVaultSeedAccountDerivationRequest {
  readonly vaultId: string;
  readonly index: number;
}

export type WrenVaultSeedAccountDerivationResult =
  | {
      readonly outcome: "derived";
      readonly vaultId: string;
      readonly index: number;
      readonly derivationPath: string;
      readonly address: string;
    }
  | { readonly outcome: "cancelled" };

export type WrenVaultSecretFlowResult =
  | {
      readonly outcome: "created";
      readonly vaultId: string;
      readonly accountType: "seed" | "private-key";
      readonly address: string;
      readonly derivationPath: string | null;
    }
  | { readonly outcome: "authorized" | "completed" | "cancelled" };

export interface WrenVaultDeletionResult {
  readonly outcome: "completed";
}

export interface WrenVaultPersonalSignRequest {
  readonly kind: "personalSign";
  readonly identity: string;
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly address: string;
  readonly derivationPath: string | null;
  readonly chainId: string;
  readonly expiresAt: number;
  readonly requesterLabel: string;
  readonly requesterUrl: string | null;
  readonly messageHex: string;
}

export interface WrenVaultEip712V4SignRequest {
  readonly kind: "eip712V4";
  readonly identity: string;
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly address: string;
  readonly derivationPath: string | null;
  readonly chainId: string;
  readonly expiresAt: number;
  readonly requesterLabel: string;
  readonly requesterUrl: string | null;
  /** Exact admitted UTF-8 JSON bytes. No digest or parsed review crosses this boundary. */
  readonly typedDataHex: string;
}

export type WrenVaultSigningRequest =
  WrenVaultPersonalSignRequest | WrenVaultEip712V4SignRequest;

export type WrenVaultSigningResult =
  | {
      readonly outcome: "signed";
      readonly identity: string;
      readonly signature: string;
    }
  | {
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    };

export type WrenVaultPersonalSignResult = WrenVaultSigningResult;
export type WrenVaultEip712V4SignResult = WrenVaultSigningResult;

export interface WrenVaultNativeTransferSigningRequest {
  readonly kind: "nativeTransfer";
  readonly phase: "native-transfer-signing-request";
  readonly confirmable: false;
  readonly operationId: string;
  readonly signer: Readonly<{
    readonly id: string;
    readonly type: "seed" | "private-key";
    readonly address: string;
    readonly vaultId: string;
    readonly derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    readonly id: string;
    readonly name: string;
    readonly testnet: boolean;
    readonly currency: Readonly<{
      readonly symbol: string;
      readonly decimals: number;
    }>;
  }>;
  readonly recipient: Readonly<{
    readonly address: string;
    readonly contact?: Readonly<{
      readonly contactId: string;
      readonly label: string;
      readonly address: string;
      readonly contactUpdatedAt: number;
      readonly trust: "local-unverified";
    }>;
  }>;
  readonly transaction: Readonly<{
    readonly type: "eip1559";
    readonly chainId: string;
    readonly nonce: string;
    readonly to: string;
    readonly value: string;
    readonly gasLimit: string;
    readonly maxFeePerGas: string;
    readonly maxPriorityFeePerGas: string;
    readonly data: "0x";
    readonly accessList: readonly [];
    readonly unsignedSerialized: string;
  }>;
  readonly reviewEvidence: Readonly<{
    readonly availableBalance: string;
    readonly simulation: Readonly<{
      readonly blockNumber: string;
      readonly gasUsed: string;
      readonly succeeded: true;
    }>;
    readonly recipientCode: "no-code" | "contract" | "eip-7702-delegation";
  }>;
  readonly preflightFingerprint: string;
  readonly configFingerprint: string;
  readonly evidenceExpiresAtMs: number;
  readonly createdAtMs: number;
}

export type WrenVaultNativeTransferSigningResult =
  | {
      readonly outcome: "signed";
      readonly identity: string;
      readonly rawTransaction: string;
    }
  | {
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    };

export interface WrenVaultContractCallSigningRequest {
  readonly kind: "contractCall";
  readonly phase: "contract-call-signing-request";
  readonly profile: "single-contract-call-type2-v1";
  readonly confirmable: false;
  readonly operationId: string;
  readonly intent: Readonly<{
    readonly identity: string;
    readonly fingerprint: `0x${string}`;
    readonly expiresAtMs: number;
    readonly account: string;
    readonly chainId: "eip155:1" | "eip155:11155111";
    readonly call: Readonly<{
      readonly to: string;
      readonly value: string;
      readonly data: `0x${string}`;
    }>;
  }>;
  readonly signer: Readonly<{
    readonly id: string;
    readonly type: "seed" | "private-key";
    readonly address: string;
    readonly vaultId: string;
    readonly derivationPath: string | null;
  }>;
  readonly chain: Readonly<{
    readonly id: "eip155:1" | "eip155:11155111";
    readonly name: "Mainnet" | "Sepolia";
    readonly testnet: boolean;
    readonly currency: Readonly<{
      readonly symbol: "ETH" | "sepETH";
      readonly decimals: 18;
    }>;
  }>;
  readonly transaction: Readonly<{
    readonly type: "eip1559";
    readonly chainId: string;
    readonly nonce: string;
    readonly to: string;
    readonly value: string;
    readonly gasLimit: string;
    readonly maxFeePerGas: string;
    readonly maxPriorityFeePerGas: string;
    readonly data: `0x${string}`;
    readonly accessList: readonly [];
    readonly unsignedSerialized: `0x02${string}`;
  }>;
  readonly reviewEvidence: Readonly<{
    readonly anchor: Readonly<{
      readonly number: string;
      readonly hash: `0x${string}`;
      readonly gasLimit: string;
    }>;
    readonly balances: Readonly<{
      readonly anchored: string;
      readonly pending: string;
    }>;
    readonly nonces: Readonly<{
      readonly anchored: string;
      readonly pending: string;
    }>;
    readonly gasEstimated: string;
    readonly nextBaseFeePerGas: string;
    readonly code: Readonly<{
      readonly sender: "0x";
      readonly target: `0x${string}`;
    }>;
    readonly simulation: Readonly<{
      readonly blockNumber: string;
      readonly blockHash: `0x${string}`;
      readonly parentHash: `0x${string}`;
      readonly gasUsed: string;
      readonly callCount: 1;
      readonly succeeded: true;
    }>;
  }>;
  readonly preflightFingerprint: `0x${string}`;
  readonly configFingerprint: `0x${string}`;
  readonly observedAtMs: number;
  readonly evaluatedAtMs: number;
  readonly evidenceExpiresAtMs: number;
  readonly createdAtMs: number;
}

export type WrenVaultContractCallSigningResult =
  | {
      readonly outcome: "signed";
      readonly identity: string;
      readonly rawTransaction: string;
    }
  | {
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    };

/**
 * Qualification-only EIP-5792 bridge shape.  Each element is the existing
 * exact single-contract-call profile: a bundle never becomes a generic native
 * transaction or changes an individual finalizer's wire contract.
 */
/** Canonical domain aliases prevent bridge/native-contract drift. */
export type WrenVaultWalletCall = DomainWalletCallNativeCall;
export type WrenVaultWalletCallBundleCalls = DomainWalletCallNativeCalls;
export type WrenVaultWalletCallBundleReviewRequest =
  DomainWalletCallBundleReviewRequest;
export type WrenVaultWalletCallBundleReviewResult =
  DomainWalletCallBundleReviewResult;
export type WrenVaultSignNextWalletCallRequest =
  DomainSignNextWalletCallRequest;
export type WrenVaultSignNextWalletCallResult = DomainSignNextWalletCallResult;

/**
 * Native-only exact ERC-20 transfer surface. These aliases intentionally make the Expo bridge
 * structurally identical to the domain verifier's request/evidence contract. The platform
 * capability remains disabled, but a later enabled implementation cannot silently invent a
 * second wire shape.
 */
export type WrenVaultErc20TransferSigningRequest =
  DomainErc20TransferSigningRequest;
export type WrenVaultErc20TransferSigningResult =
  DomainErc20TransferSigningAuthorization;

export type WrenVaultEip7702RevocationSigningRequest =
  DomainEip7702RevocationSigningRequest;
export type WrenVaultEip7702RevocationSigningResult =
  DomainEip7702RevocationSigningAuthorization;

/** Canonical fixed-catalog Earn workflow bridge; distribution remains independently gated. */
export type WrenVaultEarnWorkflowSigningRequest =
  DomainEarnWorkflowSigningRequest;
export type WrenVaultEarnWorkflowSigningResult = DomainEarnWorkflowNativeResult;
