import { NativeModule, requireNativeModule } from "expo";

import type {
  WrenVaultSecretFlowRequest,
  WrenVaultSecretFlowResult,
  WrenVaultDeletionResult,
  WrenVaultContractCallSigningRequest,
  WrenVaultContractCallSigningResult,
  WrenVaultNativeTransferSigningRequest,
  WrenVaultNativeTransferSigningResult,
  WrenVaultSigningRequest,
  WrenVaultSigningResult,
  WrenVaultReconciliationSnapshot,
  WrenVaultReconciliationResult,
  WrenVaultStatus,
} from "./WrenVault.types";

declare class WrenVaultModule extends NativeModule {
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
  reconcileAsync(
    snapshot: WrenVaultReconciliationSnapshot,
  ): Promise<WrenVaultReconciliationResult>;
  deleteAuthorizedVaultAsync(vaultId: string): Promise<WrenVaultDeletionResult>;
  lockAsync(): Promise<void>;
}

export default requireNativeModule<WrenVaultModule>("WrenVault");
