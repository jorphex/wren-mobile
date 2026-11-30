import type { SimulatedBalanceChanges } from "../../../src/domain/rpcEvidence";
import type { AddressSafetyHint } from "../../../src/domain/addressSafety";
import type {
  Erc20TransferSigningAuthorization as DomainErc20TransferSigningAuthorization,
  Erc20TransferSigningRequest as DomainErc20TransferSigningRequest,
} from "../../../src/domain/erc20TransferExecution";
import type {
  Eip7702RevocationSigningAuthorization as DomainEip7702RevocationSigningAuthorization,
  Eip7702RevocationSigningRequest as DomainEip7702RevocationSigningRequest,
} from "../../../src/domain/eip7702Revocation";
import type { ContractCallSigningRequest as DomainContractCallSigningRequest } from "../../../src/domain/contractCallExecution";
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

export type WrenVaultBridgeSigner =
  | Readonly<{
      readonly id: string;
      readonly type: "seed";
      readonly address: string;
      readonly vaultId: string;
      readonly derivationPath: string;
    }>
  | Readonly<{
      readonly id: string;
      readonly type: "private-key";
      readonly address: string;
      readonly vaultId: string;
    }>;

export interface WrenVaultStatus {
  readonly schemaVersion: 8;
  readonly implementation: "foundation-core-canary";
  readonly coreAbiVersion: 1;
  readonly coreSelfTestPassed: true;
  readonly locked: true;
  readonly walletCount: 0;
  readonly qualificationBuild: boolean;
  readonly canStoreSecrets: boolean;
  /** Native-owned Web3 Secret Storage V3 picker/password/import boundary. */
  readonly canImportKeystore: boolean;
  readonly canDeriveSeedAccounts: boolean;
  readonly canSignPersonalMessage: boolean;
  /** Dedicated exact-byte legacy V3 boundary; independent of V4. */
  readonly canSignEip712V3: boolean;
  readonly canSignEip712V4: boolean;
  readonly canSignNativeTransfer: boolean;
  /** Dedicated exact V1 user-fee proof; independent of automatic-fee signing. */
  readonly canEditEip1559Fees: boolean;
  readonly canSignContractCall: boolean;
  readonly canTransferErc20: boolean;
  readonly canRevokeEip7702: boolean;
  /** Dedicated replacement-review capability; never generic transaction signing. */
  readonly canSignEip1559Replacement: boolean;
  /** Dedicated one-call-at-a-time Sweep review; never generic transaction signing. */
  readonly canSignSweepCall: boolean;
  readonly canExecuteWalletCalls: boolean;
  readonly canExecuteEarnWorkflow: boolean;
}

/** Public-only, wire-safe projection of one already-admitted Sweep call review. */
export interface WrenVaultSweepCallSigningRequest {
  readonly kind: "sweepCall";
  readonly phase: "sweep-call-signing-request";
  readonly confirmable: false;
  readonly operationId: `txop:${string}`;
  readonly sweepId: `sweep:${string}`;
  readonly evidenceFingerprint: `0x${string}`;
  readonly recipient: string;
  readonly callIndex: number;
  readonly callCount: number;
  /** Opaque, volatile native session. Null is required for call zero. */
  readonly continuationSessionId: string | null;
  readonly profile: "native-transfer-type2-v1" | "erc20-transfer-type2-v1";
  readonly signer: Readonly<{
    readonly id: `local:${string}:${string}`;
    readonly address: string;
  }>;
  readonly chain: Readonly<{
    readonly id: `eip155:${string}`;
    readonly configFingerprint: `0x${string}`;
  }>;
  readonly call: Readonly<{
    readonly index: number;
    readonly kind: "native-transfer" | "erc20-transfer";
    readonly to: string;
    readonly data: `0x${string}`;
    readonly value: string;
  }>;
  readonly preflight: Readonly<{
    readonly kind: "sweep-call-preflight-v1";
    readonly evidenceFingerprint: `0x${string}`;
    readonly configFingerprint: `0x${string}`;
    readonly callIndex: number;
    readonly profile: "native-transfer-type2-v1" | "erc20-transfer-type2-v1";
    readonly anchor: Readonly<{
      readonly number: string;
      readonly hash: `0x${string}`;
    }>;
    readonly nonce: string;
    readonly nativeBalance: Readonly<{
      readonly anchored: string;
      readonly pending: string;
    }>;
    readonly code: Readonly<{
      readonly senderHash: `0x${string}`;
      readonly targetHash: `0x${string}`;
    }>;
    readonly token: Readonly<{
      readonly address: string;
      readonly balance: string;
      readonly decimals: number;
      readonly allowance: "not-applicable-direct-transfer";
    }> | null;
    readonly fee: Readonly<{
      readonly gasEstimate: string;
      readonly gasLimit: string;
      readonly maxFeePerGas: string;
      readonly maxPriorityFeePerGas: string;
      readonly executionMaximumFee: string;
      readonly l1Fee: string;
    }>;
    readonly simulation: Readonly<{
      readonly source: "eth-simulate-v1" | "eth-call-fallback";
      readonly blockNumber: string | null;
      readonly blockHash: `0x${string}` | null;
      readonly parentHash: `0x${string}` | null;
      readonly gasUsed: string | null;
      readonly succeeded: true;
      readonly returnData: `0x${string}`;
    }>;
    readonly unsignedTransaction: `0x02${string}`;
    readonly observedAtMs: number;
    readonly expiresAtMs: number;
  }>;
  readonly review: Readonly<{
    readonly operationId: `txop:${string}`;
    readonly profile: "native-transfer-type2-v1" | "erc20-transfer-type2-v1";
    readonly chainId: `eip155:${string}`;
    readonly configFingerprint: `0x${string}`;
    readonly preflightFingerprint: `0x${string}`;
    readonly signerId: `local:${string}:${string}`;
    readonly signerAddress: string;
    readonly unsignedTransaction: `0x02${string}`;
    readonly state: "reviewing";
    readonly rawTransaction: null;
    readonly hash: null;
    readonly createdAt: number;
    readonly updatedAt: number;
  }>;
  readonly evidenceExpiresAtMs: number;
  readonly execution: "sequential-non-atomic";
  readonly nonAtomicWarning: true;
  readonly remainingCallsAutoRun: false;
}

export type WrenVaultSweepCallSigningResult =
  | Readonly<{
      readonly outcome: "signed";
      readonly identity: `txop:${string}`;
      readonly operationId: `txop:${string}`;
      readonly rawTransaction: `0x02${string}`;
      readonly transactionHash: `0x${string}`;
      readonly evidenceFingerprint: `0x${string}`;
      readonly evidenceExpiresAtMs: number;
      readonly profile: "native-transfer-type2-v1" | "erc20-transfer-type2-v1";
      readonly unsignedTransaction: `0x02${string}`;
      readonly callIndex: number;
      readonly callCount: number;
      /** Null only after the final call consumes the native session. */
      readonly continuationSessionId: string | null;
      readonly configFingerprint: `0x${string}`;
      readonly broadcastable: false;
    }>
  | Readonly<{
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: `txop:${string}`;
    }>;

/**
 * Dedicated replacement native-review contract. Parent calldata remains in the exact signed raw
 * parent, while native analysis exposes hashes/lengths and independently confirms every
 * relationship before signing.
 * The app does not route to this surface until a separate product-execution decision.
 */
export interface WrenVaultEip1559ReplacementSigningRequest {
  readonly kind: "eip1559Replacement";
  readonly phase: "eip1559-replacement-signing-request";
  readonly profile: "eip1559-replacement-type2-v1";
  readonly confirmable: false;
  readonly operationId: string;
  readonly replacementKind: "speed-up" | "cancel";
  readonly signer: WrenVaultBridgeSigner;
  readonly chain: Readonly<{
    readonly id: `eip155:${string}`;
    readonly name: string;
    readonly testnet: boolean;
  }>;
  readonly parent: Readonly<{
    readonly signedSerialized: `0x02${string}`;
    readonly hash: `0x${string}`;
  }>;
  readonly replacement: Readonly<{
    readonly unsignedSerialized: `0x02${string}`;
  }>;
  /** Keccak(unsignedSerialized)-sorted, 1–32 same-nonce unsigned envelopes; parent appears once. */
  readonly candidates: readonly Readonly<{
    readonly unsignedSerialized: `0x02${string}`;
  }>[];
  readonly additionalFee:
    | Readonly<{ readonly kind: "none" }>
    | Readonly<{
        readonly kind: "op-stack-l1-fee";
        readonly oracle: "0x420000000000000000000000000000000000000F";
        readonly candidates: readonly Readonly<{
          readonly unsignedTransaction: `0x02${string}`;
          readonly l1Fee: string;
        }>[];
        readonly replacement: Readonly<{
          readonly unsignedTransaction: `0x02${string}`;
          readonly l1Fee: string;
        }>;
      }>;
  readonly configFingerprint: `0x${string}`;
  readonly intentFingerprint: `0x${string}`;
  readonly observedAtMs: number;
  readonly evidenceExpiresAtMs: number;
}

export type WrenVaultEip1559ReplacementSigningResult =
  | {
      readonly outcome: "signed";
      readonly identity: string;
      readonly rawTransaction: `0x02${string}`;
      readonly broadcastable: false;
    }
  | {
      readonly outcome: "rejected" | "expired" | "interrupted";
      readonly identity: string;
    };

export type WrenVaultSecretFlowRequest =
  | { readonly kind: "createSeed"; readonly wordCount: 12 | 24 }
  | {
      readonly kind:
        | "createPrivateKey"
        | "importMnemonic"
        | "importPrivateKey"
        | "importKeystore";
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
  /** Present for seed children; omitted for a standalone private-key signer. */
  readonly derivationPath?: string;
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
  /** Every live SQLite account address, including watch-only accounts. */
  readonly occupiedAddresses: readonly string[];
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

export interface WrenVaultEip712V3SignRequest {
  readonly kind: "eip712V3";
  readonly identity: string;
  readonly vaultId: string;
  readonly accountType: "seed" | "private-key";
  readonly address: string;
  readonly derivationPath: string | null;
  readonly chainId: string;
  readonly expiresAt: number;
  readonly requesterLabel: string;
  readonly requesterUrl: string | null;
  /** Exact admitted UTF-8 JSON bytes. Native V3 analysis never re-encodes through V4. */
  readonly typedDataHex: string;
  /** Keccak-256 commitment to the exact bytes above, checked again by native core. */
  readonly sourceCommitment: `0x${string}`;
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

export type WrenVaultEip712V3SignResult =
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

/** Bigint-free native bridge projection of the exact V1 fee-edit preparation. */
export interface WrenVaultEip1559FeeEditTransaction {
  readonly type: "eip1559";
  readonly chainId: `eip155:${string}`;
  readonly nonce: string;
  readonly to: string;
  readonly value: string;
  readonly data: `0x${string}`;
  readonly gasLimit: string;
  readonly maxFeePerGas: string;
  readonly maxPriorityFeePerGas: string;
  readonly accessList: readonly [];
  readonly unsignedSerialized: `0x02${string}`;
  readonly fingerprint: `0x${string}`;
}

export interface WrenVaultEip1559FeeEditPreparation {
  readonly kind: "eip1559-fee-edit-preparation";
  readonly phase: "user-fees-prepared";
  readonly schemaVersion: 1;
  readonly profile: "eip1559-user-fee-edit-preparation-v1";
  readonly confirmable: false;
  readonly signable: false;
  readonly broadcastable: false;
  readonly source: Readonly<{
    readonly operationId: `txop:${string}`;
    readonly profile:
      | "native-transfer-type2-v1"
      | "single-contract-call-type2-v1"
      | "erc20-transfer-type2-v1";
    readonly chainId: `eip155:${string}`;
    readonly configFingerprint: `0x${string}`;
    readonly preflightFingerprint: `0x${string}`;
    readonly signerId: `local:${string}:${string}`;
    readonly signerAddress: string;
    readonly unsignedTransaction: `0x02${string}`;
    readonly state: "reviewing";
    readonly createdAt: number;
    readonly updatedAt: number;
  }>;
  readonly sourceFingerprint: `0x${string}`;
  readonly original: WrenVaultEip1559FeeEditTransaction;
  readonly edited: WrenVaultEip1559FeeEditTransaction;
  readonly fees: Readonly<{
    readonly policy: "user-override";
    readonly maxBaseFeePerGas: string;
    readonly maxPriorityFeePerGas: string;
    readonly maxFeePerGas: string;
  }>;
  readonly observedAtMs: number;
  readonly expiresAtMs: number;
  readonly fingerprint: `0x${string}`;
}

export interface WrenVaultNativeTransferSigningRequest {
  readonly kind: "nativeTransfer";
  readonly phase: "native-transfer-signing-request";
  readonly confirmable: false;
  readonly operationId: string;
  /** Android review metadata from the anchored recipient code. */
  readonly recipientCodeHash?: string;
  readonly addressSafety?: readonly AddressSafetyHint[];
  readonly signer: WrenVaultBridgeSigner;
  readonly chain: Readonly<{
    readonly id: string;
    readonly name: string;
    readonly testnet: boolean;
    readonly signingProfileHash?: string;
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
    readonly additionalFee?: Readonly<{
      readonly kind: "op-stack-l1-fee";
      readonly l1Fee: string;
      readonly operatorFee?: string;
      readonly oracle: "0x420000000000000000000000000000000000000F";
      readonly unsignedTransaction: `0x02${string}`;
    }>;
    readonly feeEdit?: WrenVaultEip1559FeeEditPreparation;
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

/** Canonical domain wire; native generic admission remains independently chain-restricted. */
export type WrenVaultContractCallSigningRequest = Omit<
  DomainContractCallSigningRequest,
  "intent" | "transaction" | "reviewEvidence" | "signer"
> & {
  readonly signer: WrenVaultBridgeSigner;
  readonly simulatedBalanceChanges?: SimulatedBalanceChanges;
  readonly addressSafety?: readonly AddressSafetyHint[];
  /** Empty strings carry creation through Expo's nested Any converter. */
  readonly intent: DomainContractCallSigningRequest["intent"] & {
    readonly call: { readonly to: string };
  };
  readonly transaction: DomainContractCallSigningRequest["transaction"] & {
    readonly to: string;
  };
  readonly reviewEvidence: Omit<
    DomainContractCallSigningRequest["reviewEvidence"],
    "feeEdit"
  > & { readonly feeEdit?: WrenVaultEip1559FeeEditPreparation };
};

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
export type WrenVaultWalletCallBundleReviewRequest = Omit<
  DomainWalletCallBundleReviewRequest,
  "signer"
> & {
  readonly signer: WrenVaultBridgeSigner;
  readonly addressSafety?: readonly AddressSafetyHint[];
};
export type WrenVaultWalletCallBundleReviewResult =
  DomainWalletCallBundleReviewResult;
export type WrenVaultSignNextWalletCallRequest = Omit<
  DomainSignNextWalletCallRequest,
  "request"
> & {
  readonly request:
    WrenVaultNativeTransferSigningRequest | WrenVaultContractCallSigningRequest;
};
export type WrenVaultSignNextWalletCallResult = DomainSignNextWalletCallResult;

/**
 * Native-only exact ERC-20 transfer surface. These aliases intentionally make the Expo bridge
 * structurally identical to the domain verifier's request/evidence contract. The platform
 * capability remains disabled, but a later enabled implementation cannot silently invent a
 * second wire shape.
 */
export type WrenVaultErc20TransferSigningRequest = Omit<
  DomainErc20TransferSigningRequest,
  "reviewEvidence" | "signer"
> & {
  readonly signer: WrenVaultBridgeSigner;
  readonly addressSafety?: readonly AddressSafetyHint[];
  readonly reviewEvidence: Omit<
    DomainErc20TransferSigningRequest["reviewEvidence"],
    "additionalFee" | "feeEdit"
  > & {
    readonly additionalFee?: Readonly<{
      readonly kind: "op-stack-l1-fee";
      readonly l1Fee: string;
      readonly operatorFee?: string;
      readonly oracle: "0x420000000000000000000000000000000000000F";
      readonly unsignedTransaction: `0x02${string}`;
    }>;
    readonly feeEdit?: WrenVaultEip1559FeeEditPreparation;
  };
};
export type WrenVaultErc20TransferSigningResult =
  DomainErc20TransferSigningAuthorization;

export type WrenVaultEip7702RevocationSigningRequest = Omit<
  DomainEip7702RevocationSigningRequest,
  "signer"
> & { readonly signer: WrenVaultBridgeSigner };
export type WrenVaultEip7702RevocationSigningResult =
  DomainEip7702RevocationSigningAuthorization;

/** Canonical fixed-catalog Earn workflow bridge; distribution remains independently gated. */
export type WrenVaultEarnWorkflowSigningRequest = Omit<
  DomainEarnWorkflowSigningRequest,
  "contractCall"
> & { readonly contractCall: WrenVaultContractCallSigningRequest };
export type WrenVaultEarnWorkflowSigningResult = DomainEarnWorkflowNativeResult;
