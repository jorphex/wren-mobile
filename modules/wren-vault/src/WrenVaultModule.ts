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
  WrenVaultSigningRequest,
  WrenVaultSigningResult,
  WrenVaultReconciliationSnapshot,
  WrenVaultReconciliationResult,
  WrenVaultSeedAccountDerivationRequest,
  WrenVaultSeedAccountDerivationResult,
  WrenVaultStatus,
} from "./WrenVault.types";

declare class WrenVaultModule extends NativeModule {
  readonly qualificationBuild: boolean;
  getStatusAsync(): Promise<WrenVaultStatus>;
  presentSecretFlowAsync(
    request: WrenVaultSecretFlowRequest,
  ): Promise<WrenVaultSecretFlowResult>;
  presentSigningFlowAsync(
    request: WrenVaultSigningRequest,
  ): Promise<WrenVaultSigningResult>;
  presentNativeTransferSigningFlowAsync(
    request: WrenVaultNativeTransferSigningRequest,
  ): Promise<WrenVaultNativeTransferSigningResult>;
  presentContractCallSigningFlowAsync(
    request: WrenVaultContractCallSigningRequest,
  ): Promise<WrenVaultContractCallSigningResult>;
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
  presentEip7702RevocationSigningFlowAsync(
    request: WrenVaultEip7702RevocationSigningRequest,
  ): Promise<WrenVaultEip7702RevocationSigningResult>;
  earnWorkflow(
    request: WrenVaultEarnWorkflowSigningRequest,
  ): Promise<WrenVaultEarnWorkflowSigningResult>;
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
