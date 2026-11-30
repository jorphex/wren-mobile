import { Platform } from "react-native";
import type { AddressSafetyHint } from "../../domain/addressSafety";
import type { SimulatedBalanceChanges } from "../../domain/rpcEvidence";
import WrenVaultModule from "../../../modules/wren-vault";
import { loadSigningProfiles } from "./signingProfiles";
import type {
  WrenVaultEarnWorkflowSigningRequest,
  WrenVaultEip7702RevocationSigningRequest,
  WrenVaultNativeTransferSigningRequest,
  WrenVaultSignNextWalletCallRequest,
  WrenVaultWalletCallBundleReviewRequest,
} from "../../../modules/wren-vault";

import type { SecretAccount } from "../../domain/account";
import type { TransactionReplacementNativeReviewPort } from "../../application/transactionReplacement";
import type { SweepRuntimeNativeReviewPort } from "../../application/sweepRuntime.native";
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
import {
  MAX_EIP712_IDENTITY_LENGTH,
  type Eip712Review,
} from "../../domain/eip712";
import type { Eip712V3CompatibilityReview } from "../../domain/eip712V3Compatibility";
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
  encodeVaultReconciliationSnapshotForNative,
} from "./secretFlow";
import {
  decodeEip712V4SignResult,
  decodeEip712V3SignResult,
  decodePersonalSignResult,
  normalizeEip712V4SignRequest,
  normalizeEip712V3SignRequest,
  normalizePersonalSignRequest,
} from "./signingFlow";
import { validateFoundationStatus } from "./status";
import {
  assertSweepCallSigningResult,
  normalizeSweepCallSigningRequest,
} from "./sweep";
import { encodeNativeBridgeSigner } from "./bridgeSigner";
import {
  encodeContractCallRequestForNative,
  encodeErc20TransferRequestForNative,
  encodeFeeEditForNative,
} from "./transactionBridge";
import { withProtectedNativePresentation } from "./nativePresentation";

let activeSweepOperationId: `txop:${string}` | null = null;
const EIP712_REQUEST_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;

function androidAddressSafety(
  addressSafety: readonly AddressSafetyHint[] | undefined,
) {
  return Platform.OS === "android" && addressSafety?.length
    ? { addressSafety }
    : {};
}

function nativeTransferRequest(
  request: NativeTransferSigningRequest,
): WrenVaultNativeTransferSigningRequest {
  const { feeEdit, ...reviewEvidence } = request.reviewEvidence;
  return {
    ...request,
    signer: encodeNativeBridgeSigner(request.signer),
    reviewEvidence: feeEdit
      ? { ...reviewEvidence, feeEdit: encodeFeeEditForNative(feeEdit) }
      : reviewEvidence,
  };
}

export const nativeVault: VaultPort &
  NativeSecretFlowPort &
  NativeSeedAccountDerivationPort &
  NativeSigningFlowPort &
  NativeTransferSigningFlowPort &
  ContractCallSigningFlowPort &
  Erc20TransferSigningFlowPort &
  Eip7702RevocationSigningFlowPort &
  EarnWorkflowSigningFlowPort &
  TransactionReplacementNativeReviewPort &
  SweepRuntimeNativeReviewPort &
  WalletCallNativeFlowPort = Object.freeze({
  showsAddressSafety: Platform.OS === "android",
  async getStatus() {
    const status = validateFoundationStatus(
      await WrenVaultModule.getStatusAsync(),
    );
    if (status.qualificationBuild) await loadSigningProfiles();
    return status;
  },
  async reconcile(snapshot: VaultReconciliationSnapshot) {
    return decodeReconciliationResult(
      await WrenVaultModule.reconcileAsync(
        encodeVaultReconciliationSnapshotForNative(snapshot),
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
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "createSeed",
          wordCount,
        }),
      ),
    );
  },
  async createPrivateKey() {
    return decodeCreatedSecretFlowResult(
      "private-key",
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "createPrivateKey",
        }),
      ),
    );
  },
  async importMnemonic() {
    return decodeCreatedSecretFlowResult(
      "seed",
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({ kind: "importMnemonic" }),
      ),
    );
  },
  async importPrivateKey() {
    return decodeCreatedSecretFlowResult(
      "private-key",
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "importPrivateKey",
        }),
      ),
    );
  },
  async importKeystore() {
    return decodeCreatedSecretFlowResult(
      "private-key",
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({ kind: "importKeystore" }),
      ),
    );
  },
  async recoverInterrupted(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoveredSecretFlowResult(
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "recoverInterrupted",
          vaultId,
        }),
      ),
    );
  },
  async deriveSeedAccount(request: NativeSeedAccountDerivationRequest) {
    return decodeSeedAccountDerivationResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.deriveSeedAccountAsync(request),
      ),
    );
  },
  async revealMnemonic(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoverySecretFlowResult(
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "revealMnemonic",
          vaultId,
        }),
      ),
    );
  },
  async revealPrivateKey(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoverySecretFlowResult(
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "revealPrivateKey",
          vaultId,
        }),
      ),
    );
  },
  async verifySeedBackup(vaultId: string) {
    assertVaultId(vaultId);
    return decodeRecoverySecretFlowResult(
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "verifySeedBackup",
          vaultId,
        }),
      ),
    );
  },
  async authorizeVaultDeletion(vaultId: string) {
    assertVaultId(vaultId);
    return decodeVaultDeletionAuthorizationResult(
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSecretFlowAsync({
          kind: "deleteVault",
          vaultId,
        }),
      ),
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
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSigningFlowAsync(request),
      ),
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
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentSigningFlowAsync(request),
      ),
    );
  },
  async eip712V3(account: SecretAccount, review: Eip712V3CompatibilityReview) {
    const request = normalizeEip712V3SignRequest(
      account,
      review,
      Math.floor(Date.now() / 1_000),
    );
    return decodeEip712V3SignResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentEip712V3SigningFlowAsync(request),
      ),
    );
  },
  async cancelEip712V3(identity: string) {
    if (
      typeof identity !== "string" ||
      identity.length === 0 ||
      identity.length > MAX_EIP712_IDENTITY_LENGTH ||
      !EIP712_REQUEST_IDENTITY.test(identity)
    ) {
      throw new Error("Invalid EIP-712 V3 identity");
    }
    await WrenVaultModule.cancelEip712V3SigningFlowAsync(identity);
  },
  async nativeTransfer(
    request: NativeTransferSigningRequest,
    recipientCodeHash?: string,
    addressSafety?: readonly AddressSafetyHint[],
  ) {
    return verifyNativeTransferSigningResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentNativeTransferSigningFlowAsync({
          ...nativeTransferRequest(request),
          ...(Platform.OS === "android" &&
            recipientCodeHash && { recipientCodeHash }),
          ...androidAddressSafety(addressSafety),
        }),
      ),
    );
  },
  async cancelNativeTransfer(operationId: string) {
    if (!/^txop:[0-9a-f]{32}$/u.test(operationId)) {
      throw new Error("Invalid native-transfer operation id");
    }
    await WrenVaultModule.cancelNativeTransferSigningFlowAsync(operationId);
  },
  showsBalancePreview: Platform.OS === "android",
  async contractCall(
    request: ContractCallSigningRequest,
    balanceChanges?: SimulatedBalanceChanges,
    addressSafety?: readonly AddressSafetyHint[],
  ) {
    return verifyContractCallSigningResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentContractCallSigningFlowAsync({
          ...encodeContractCallRequestForNative(request),
          ...(balanceChanges && { simulatedBalanceChanges: balanceChanges }),
          ...androidAddressSafety(addressSafety),
        }),
      ),
    );
  },
  async cancelContractCall(operationId: string) {
    if (!/^txop:[0-9a-f]{32}$/u.test(operationId)) {
      throw new Error("Invalid contract-call operation id");
    }
    await WrenVaultModule.cancelContractCallSigningFlowAsync(operationId);
  },
  async erc20Transfer(
    request: Erc20TransferSigningRequest,
    addressSafety?: readonly AddressSafetyHint[],
  ) {
    return verifyErc20TransferSigningResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentErc20TransferSigningFlowAsync({
          ...encodeErc20TransferRequestForNative(request),
          ...androidAddressSafety(addressSafety),
        }),
      ),
    );
  },
  async cancelErc20Transfer(operationId: string) {
    if (!/^txop:[0-9a-f]{32}$/u.test(operationId)) {
      throw new Error("Invalid ERC-20 operation id");
    }
    await WrenVaultModule.cancelErc20TransferSigningFlowAsync(operationId);
  },
  async eip7702Revocation(request: Eip7702RevocationSigningRequest) {
    const nativeRequest: WrenVaultEip7702RevocationSigningRequest = {
      ...request,
      signer: encodeNativeBridgeSigner(request.signer),
    };
    return verifyEip7702RevocationSigningResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentEip7702RevocationSigningFlowAsync(nativeRequest),
      ),
    );
  },
  async reviewReplacement(
    input: Parameters<
      TransactionReplacementNativeReviewPort["reviewReplacement"]
    >[0],
  ) {
    // Keep this a dedicated bridge mapping. Android recomputes every cryptographic and
    // relationship fact from the raw type-2 bytes; this adapter never forwards a generic digest
    // or a caller-selected review commitment.
    return withProtectedNativePresentation(() =>
      WrenVaultModule.presentEip1559ReplacementSigningFlowAsync({
        kind: "eip1559Replacement",
        phase: "eip1559-replacement-signing-request",
        profile: "eip1559-replacement-type2-v1",
        confirmable: false,
        operationId: input.attemptId,
        replacementKind: input.replacementKind,
        signer: encodeNativeBridgeSigner(input.signer),
        chain: {
          id: input.chain.id as `eip155:${string}`,
          name: input.chain.name,
          testnet: input.chain.testnet,
        },
        parent: {
          signedSerialized: input.originalRawTransaction as `0x02${string}`,
          hash: input.originalHash as `0x${string}`,
        },
        replacement: {
          unsignedSerialized:
            input.replacementUnsignedTransaction as `0x02${string}`,
        },
        candidates: input.candidateUnsignedTransactions.map((candidate) => ({
          unsignedSerialized: candidate.unsignedSerialized as `0x02${string}`,
        })),
        additionalFee:
          input.additionalFee.kind === "none"
            ? { kind: "none" }
            : {
                kind: "op-stack-l1-fee",
                oracle: input.additionalFee.oracle,
                candidates: input.additionalFee.candidates.map((candidate) => ({
                  unsignedTransaction: candidate.unsignedTransaction,
                  l1Fee: candidate.l1Fee.toString(),
                })),
                replacement: {
                  unsignedTransaction:
                    input.additionalFee.replacement.unsignedTransaction,
                  l1Fee: input.additionalFee.replacement.l1Fee.toString(),
                },
              },
        configFingerprint: input.configFingerprint as `0x${string}`,
        intentFingerprint: input.intentFingerprint as `0x${string}`,
        observedAtMs: input.observedAtMs,
        evidenceExpiresAtMs: input.evidenceExpiresAtMs,
      }),
    );
  },
  async cancelReplacement(attemptId: string): Promise<void> {
    if (!/^txra:[0-9a-f]{32}$/.test(attemptId)) {
      throw new Error("Invalid replacement operation id");
    }
    // This is a narrow native-review interruption, not a vault lock. Native
    // compares the ID against its single active replacement controller.
    await WrenVaultModule.cancelEip1559ReplacementSigningFlowAsync(attemptId);
  },
  async getSweepCapability() {
    const status = validateFoundationStatus(
      await WrenVaultModule.getStatusAsync(),
    );
    if (
      status.qualificationBuild !== true ||
      status.canSignSweepCall !== true
    ) {
      throw new Error("Native Sweep review is unavailable");
    }
    return Object.freeze({
      qualificationBuild: true as const,
      canReviewSweep: true as const,
    });
  },
  async reviewAndSign(
    input: Parameters<SweepRuntimeNativeReviewPort["reviewAndSign"]>[0],
  ) {
    if (activeSweepOperationId !== null) {
      throw new Error("A native Sweep review is already active");
    }
    const request = normalizeSweepCallSigningRequest(input);
    activeSweepOperationId = request.operationId;
    try {
      return assertSweepCallSigningResult(
        await withProtectedNativePresentation(() =>
          WrenVaultModule.presentSweepCallSigningFlowAsync(request),
        ),
      );
    } finally {
      if (activeSweepOperationId === request.operationId) {
        activeSweepOperationId = null;
      }
    }
  },
  cancelSweepReview(
    operationId: Parameters<
      SweepRuntimeNativeReviewPort["cancelSweepReview"]
    >[0],
  ) {
    // Runtime-wide cancellation intentionally has no broader native authority.
    // A prepared operation id is required to target the single active review.
    if (operationId === null || operationId !== activeSweepOperationId) return;
    void WrenVaultModule.cancelSweepCallSigningFlowAsync(operationId).catch(
      () => undefined,
    );
  },
  clearSweepContinuation(continuationSessionId: string) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(
        continuationSessionId,
      )
    ) {
      return;
    }
    // Registry-only, idempotent cleanup for a process-local Sweep session.
    // It cannot lock the vault or affect another native review.
    void WrenVaultModule.clearSweepContinuationAsync(
      continuationSessionId,
    ).catch(() => undefined);
  },
  async earnWorkflow(request: EarnWorkflowSigningRequest) {
    const nativeRequest: WrenVaultEarnWorkflowSigningRequest = {
      ...request,
      contractCall: encodeContractCallRequestForNative(request.contractCall),
    };
    const raw = await withProtectedNativePresentation(() =>
      WrenVaultModule.earnWorkflow(nativeRequest),
    );
    verifyEarnWorkflowNativeResult(request, raw);
    return raw;
  },
  async cancelEarnWorkflow(operationId: string) {
    if (!/^txop:[0-9a-f]{32}$/u.test(operationId)) {
      throw new Error("Invalid Earn operation id");
    }
    await WrenVaultModule.cancelEarnWorkflowSigningFlowAsync(operationId);
  },
  async reviewWalletCallBundle(
    request: WalletCallBundleReviewRequest,
    addressSafety?: readonly AddressSafetyHint[],
  ) {
    const nativeRequest: WrenVaultWalletCallBundleReviewRequest = {
      ...request,
      signer: encodeNativeBridgeSigner(request.signer),
      ...androidAddressSafety(addressSafety),
    };
    return verifyWalletCallBundleReviewResult(
      request,
      await withProtectedNativePresentation(() =>
        WrenVaultModule.presentWalletCallBundleReviewAsync(nativeRequest),
      ),
    );
  },
  async signNextWalletCall(input: SignNextWalletCallRequest) {
    assertWalletCallSessionId(input.sessionId);
    if (!Number.isSafeInteger(input.callIndex) || input.callIndex < 0) {
      throw new Error("Invalid wallet-call index");
    }
    const nativeInput: WrenVaultSignNextWalletCallRequest = {
      ...input,
      request:
        input.request.kind === "nativeTransfer"
          ? nativeTransferRequest(input.request)
          : encodeContractCallRequestForNative(input.request),
    };
    const result = await withProtectedNativePresentation(() =>
      WrenVaultModule.signNextWalletCallAsync(nativeInput),
    );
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
