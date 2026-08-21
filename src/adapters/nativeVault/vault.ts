import WrenVaultModule from "../../../modules/wren-vault";

import type { SecretAccount } from "../../domain/account";
import {
  type ContractCallSigningRequest,
  verifyContractCallSigningResult,
} from "../../domain/contractCallExecution";
import {
  type Erc20TransferSigningRequest,
  verifyErc20TransferSigningResult,
} from "../../domain/erc20TransferExecution";
import {
  type Eip7702RevocationSigningRequest,
  verifyEip7702RevocationSigningResult,
} from "../../domain/eip7702Revocation";
import {
  type EarnWorkflowSigningRequest,
  verifyEarnWorkflowNativeResult,
} from "../../domain/earnWorkflowSigning";
import type { Eip712Review } from "../../domain/eip712";
import type { PersonalSignReview } from "../../domain/personalSign";
import {
  assertWalletCallSessionId,
  verifyWalletCallBundleReviewResult,
  type WalletCallBundleReviewRequest,
  type SignNextWalletCallRequest,
  type WalletCallNativeFlowPort,
} from "../../domain/walletCallNative";
import {
  type NativeTransferSigningRequest,
  verifyNativeTransferSigningResult,
} from "../../domain/nativeTransferExecution";
import type {
  NativeSecretFlowPort,
  NativeSeedAccountDerivationRequest,
  NativeSeedAccountDerivationPort,
  NativeSigningFlowPort,
  NativeTransferSigningFlowPort,
  ContractCallSigningFlowPort,
  Erc20TransferSigningFlowPort,
  Eip7702RevocationSigningFlowPort,
  EarnWorkflowSigningFlowPort,
  VaultPort,
  VaultReconciliationSnapshot,
} from "../../ports/vault";
import {
  assertVaultId,
  decodeCreatedSecretFlowResult,
  decodeSeedAccountDerivationResult,
  decodeReconciliationResult,
  decodeRecoverySecretFlowResult,
  decodeRecoveredSecretFlowResult,
  decodeVaultDeletionAuthorizationResult,
  decodeVaultDeletionResult,
  normalizeVaultReconciliationSnapshot,
} from "./secretFlow";
import {
  decodeEip712V4SignResult,
  decodePersonalSignResult,
  normalizeEip712V4SignRequest,
  normalizePersonalSignRequest,
} from "./signingFlow";
import { validateFoundationStatus } from "./status";

export const nativeVault: VaultPort &
  NativeSecretFlowPort &
  NativeSeedAccountDerivationPort &
  NativeSigningFlowPort &
  NativeTransferSigningFlowPort &
  ContractCallSigningFlowPort &
  Erc20TransferSigningFlowPort &
  Eip7702RevocationSigningFlowPort &
  EarnWorkflowSigningFlowPort &
  WalletCallNativeFlowPort = Object.freeze({
  async getStatus() {
    return validateFoundationStatus(await WrenVaultModule.getStatusAsync());
  },
  async reconcile(snapshot: VaultReconciliationSnapshot) {
    return decodeReconciliationResult(
      await WrenVaultModule.reconcileAsync(
        normalizeVaultReconciliationSnapshot(snapshot),
      ),
    );
  },
  async lock() {
    await WrenVaultModule.lockAsync();
  },
  async createSeed(wordCount: 12 | 24) {
    if (wordCount !== 12 && wordCount !== 24) {
      throw new Error("Unsupported recovery phrase length");
    }
    return decodeCreatedSecretFlowResult(
      "seed",
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "createSeed",
        wordCount,
      }),
    );
  },
  async createPrivateKey() {
    return decodeCreatedSecretFlowResult(
      "private-key",
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "createPrivateKey",
      }),
    );
  },
  async importMnemonic() {
    return decodeCreatedSecretFlowResult(
      "seed",
      await WrenVaultModule.presentSecretFlowAsync({ kind: "importMnemonic" }),
    );
  },
  async importPrivateKey() {
    return decodeCreatedSecretFlowResult(
      "private-key",
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "importPrivateKey",
      }),
    );
  },
  async recoverInterrupted(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoveredSecretFlowResult(
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "recoverInterrupted",
        vaultId,
      }),
    );
  },
  async deriveSeedAccount(request: NativeSeedAccountDerivationRequest) {
    return decodeSeedAccountDerivationResult(
      request,
      await WrenVaultModule.deriveSeedAccountAsync(request),
    );
  },
  async revealMnemonic(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoverySecretFlowResult(
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "revealMnemonic",
        vaultId,
      }),
    );
  },
  async revealPrivateKey(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoverySecretFlowResult(
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "revealPrivateKey",
        vaultId,
      }),
    );
  },
  async verifySeedBackup(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoverySecretFlowResult(
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "verifySeedBackup",
        vaultId,
      }),
    );
  },
  async authorizeVaultDeletion(vaultId: string) {
    assertVaultId(vaultId);
    return decodeVaultDeletionAuthorizationResult(
      await WrenVaultModule.presentSecretFlowAsync({
        kind: "deleteVault",
        vaultId,
      }),
    );
  },
  async deleteAuthorizedVault(vaultId: string) {
    assertVaultId(vaultId);
    return decodeVaultDeletionResult(
      await WrenVaultModule.deleteAuthorizedVaultAsync(vaultId),
    );
  },
  async personalSign(account: SecretAccount, review: PersonalSignReview) {
    const request = normalizePersonalSignRequest(
      account,
      review,
      Math.floor(Date.now() / 1_000),
    );
    return decodePersonalSignResult(
      request,
      await WrenVaultModule.presentSigningFlowAsync(request),
    );
  },
  async eip712V4(account: SecretAccount, review: Eip712Review) {
    const request = normalizeEip712V4SignRequest(
      account,
      review,
      Math.floor(Date.now() / 1_000),
    );
    return decodeEip712V4SignResult(
      request,
      review.digest,
      await WrenVaultModule.presentSigningFlowAsync(request),
    );
  },
  async nativeTransfer(request: NativeTransferSigningRequest) {
    return verifyNativeTransferSigningResult(
      request,
      await WrenVaultModule.presentNativeTransferSigningFlowAsync(request),
    );
  },
  async contractCall(request: ContractCallSigningRequest) {
    return verifyContractCallSigningResult(
      request,
      await WrenVaultModule.presentContractCallSigningFlowAsync(request),
    );
  },
  async erc20Transfer(request: Erc20TransferSigningRequest) {
    return verifyErc20TransferSigningResult(
      request,
      await WrenVaultModule.presentErc20TransferSigningFlowAsync(request),
    );
  },
  async eip7702Revocation(request: Eip7702RevocationSigningRequest) {
    return verifyEip7702RevocationSigningResult(
      request,
      await WrenVaultModule.presentEip7702RevocationSigningFlowAsync(request),
    );
  },
  async earnWorkflow(request: EarnWorkflowSigningRequest) {
    const raw = await WrenVaultModule.earnWorkflow(request);
    verifyEarnWorkflowNativeResult(request, raw);
    return raw;
  },
  async reviewWalletCallBundle(request: WalletCallBundleReviewRequest) {
    return verifyWalletCallBundleReviewResult(
      request,
      await WrenVaultModule.presentWalletCallBundleReviewAsync(request),
    );
  },
  async signNextWalletCall(input: SignNextWalletCallRequest) {
    assertWalletCallSessionId(input.sessionId);
    if (!Number.isSafeInteger(input.callIndex) || input.callIndex < 0) {
      throw new Error("Invalid wallet-call index");
    }
    const result = await WrenVaultModule.signNextWalletCallAsync(input);
    return input.request.kind === "nativeTransfer"
      ? verifyNativeTransferSigningResult(input.request, result)
      : verifyContractCallSigningResult(input.request, result);
  },
  async cancelWalletCallSession(sessionId: string) {
    await WrenVaultModule.cancelWalletCallSessionAsync(
      assertWalletCallSessionId(sessionId),
    );
  },
});
