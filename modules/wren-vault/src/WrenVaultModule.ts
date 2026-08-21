import { NativeModule, requireNativeModule } from "expo";

import type {
  WrenVaultSecretFlowRequest,
  WrenVaultSecretFlowResult,
  WrenVaultDeletionResult,
  WrenVaultContractCallSigningRequest,
  WrenVaultContractCallSigningResult,
  WrenVaultErc20TransferSigningRequest,
  WrenVaultErc20TransferSigningResult,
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
  presentErc20TransferSigningFlowAsync(
    request: WrenVaultErc20TransferSigningRequest,
  ): Promise<WrenVaultErc20TransferSigningResult>;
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
