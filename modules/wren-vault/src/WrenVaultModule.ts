import { NativeModule, requireNativeModule } from "expo";

import type {
  WrenVaultSecretFlowRequest,
  WrenVaultSecretFlowResult,
  WrenVaultDeletionResult,
  WrenVaultContractCallSigningRequest,
  WrenVaultContractCallSigningResult,
  WrenVaultWalletCallBundleReviewRequest,
  WrenVaultWalletCallBundleReviewResult,
  WrenVaultSignNextWalletCallRequest,
  WrenVaultSignNextWalletCallResult,
  WrenVaultErc20TransferSigningRequest,
  WrenVaultErc20TransferSigningResult,
  WrenVaultEip7702RevocationSigningRequest,
  WrenVaultEip7702RevocationSigningResult,
  WrenVaultEarnWorkflowSigningRequest,
  WrenVaultEarnWorkflowSigningResult,
  WrenVaultNativeTransferSigningRequest,
  WrenVaultNativeTransferSigningResult,
  WrenVaultEip1559ReplacementSigningRequest,
  WrenVaultEip1559ReplacementSigningResult,
  WrenVaultSweepCallSigningRequest,
  WrenVaultSweepCallSigningResult,
  WrenVaultSigningRequest,
  WrenVaultSigningResult,
  WrenVaultEip712V3SignRequest,
  WrenVaultEip712V3SignResult,
  WrenVaultReconciliationSnapshot,
  WrenVaultReconciliationResult,
  WrenVaultSeedAccountDerivationRequest,
  WrenVaultSeedAccountDerivationResult,
  WrenVaultStatus,
} from "./WrenVault.types";

declare class WrenVaultModule extends NativeModule {
  readonly qualificationBuild: boolean;
  readonly nativeSigningEnabled: boolean;
  getStatusAsync(): Promise<WrenVaultStatus>;
  getSigningProfilesAsync?(): Promise<unknown>;
  inspectSigningProfileAsync?(envelope: string): Promise<unknown>;
  importSigningProfileAsync?(envelope: string): Promise<unknown>;
  retireSigningProfileAsync?(chainId: string): Promise<unknown>;
  reconcileSigningProfilesAsync?(
    registeredChainIds: readonly string[],
  ): Promise<unknown>;
  presentSecretFlowAsync(
    request: WrenVaultSecretFlowRequest,
  ): Promise<WrenVaultSecretFlowResult>;
  presentSigningFlowAsync(
    request: WrenVaultSigningRequest,
  ): Promise<WrenVaultSigningResult>;
  presentEip712V3SigningFlowAsync(
    request: WrenVaultEip712V3SignRequest,
  ): Promise<WrenVaultEip712V3SignResult>;
  /** Idempotently interrupts only the matching active legacy V3 review. */
  cancelEip712V3SigningFlowAsync(identity: string): Promise<void>;
  presentNativeTransferSigningFlowAsync(
    request: WrenVaultNativeTransferSigningRequest,
  ): Promise<WrenVaultNativeTransferSigningResult>;
  cancelNativeTransferSigningFlowAsync(operationId: string): Promise<void>;
  presentEip1559ReplacementSigningFlowAsync(
    request: WrenVaultEip1559ReplacementSigningRequest,
  ): Promise<WrenVaultEip1559ReplacementSigningResult>;
  /** Idempotently interrupts only the matching active replacement review. */
  cancelEip1559ReplacementSigningFlowAsync(operationId: string): Promise<void>;
  presentSweepCallSigningFlowAsync(
    request: WrenVaultSweepCallSigningRequest,
  ): Promise<WrenVaultSweepCallSigningResult>;
  /** Idempotently interrupts only the matching active Sweep call review. */
  cancelSweepCallSigningFlowAsync(operationId: string): Promise<void>;
  /** Clears only the matching volatile native Sweep continuation authority. */
  clearSweepContinuationAsync(continuationSessionId: string): Promise<void>;
  presentContractCallSigningFlowAsync(
    request: WrenVaultContractCallSigningRequest,
  ): Promise<WrenVaultContractCallSigningResult>;
  cancelContractCallSigningFlowAsync(operationId: string): Promise<void>;
  presentWalletCallBundleReviewAsync(
    request: WrenVaultWalletCallBundleReviewRequest,
  ): Promise<WrenVaultWalletCallBundleReviewResult>;
  signNextWalletCallAsync(
    request: WrenVaultSignNextWalletCallRequest,
  ): Promise<WrenVaultSignNextWalletCallResult>;
  cancelWalletCallSessionAsync(sessionId: string): Promise<void>;
  presentErc20TransferSigningFlowAsync(
    request: WrenVaultErc20TransferSigningRequest,
  ): Promise<WrenVaultErc20TransferSigningResult>;
  cancelErc20TransferSigningFlowAsync(operationId: string): Promise<void>;
  presentEip7702RevocationSigningFlowAsync(
    request: WrenVaultEip7702RevocationSigningRequest,
  ): Promise<WrenVaultEip7702RevocationSigningResult>;
  earnWorkflow(
    request: WrenVaultEarnWorkflowSigningRequest,
  ): Promise<WrenVaultEarnWorkflowSigningResult>;
  /** Idempotently interrupts only the matching active Earn review. */
  cancelEarnWorkflowSigningFlowAsync(operationId: string): Promise<void>;
  reconcileAsync(
    snapshot: WrenVaultReconciliationSnapshot,
  ): Promise<WrenVaultReconciliationResult>;
  deriveSeedAccountAsync(
    request: WrenVaultSeedAccountDerivationRequest,
  ): Promise<WrenVaultSeedAccountDerivationResult>;
  deleteAuthorizedVaultAsync(vaultId: string): Promise<WrenVaultDeletionResult>;
  lockAsync(): Promise<void>;
}

export default requireNativeModule<WrenVaultModule>("WrenVault");
