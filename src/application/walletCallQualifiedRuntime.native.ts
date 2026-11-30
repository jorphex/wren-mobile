import type { SQLiteDatabase } from "expo-sqlite";
import { assessOutboundAddresses } from "./addressSafety";
import { outboundAddressTargets } from "../domain/addressSafety";

import { executeContractCall } from "./contractCallExecution";
import { executeNativeTransfer } from "./nativeTransferExecution";
import {
  executeQualifiedWalletCalls,
  type WalletCallExecutionDependencies,
  type WalletCallExecutionRequest,
  type WalletCallExecutionResult,
  type WalletCallPrepareResult,
  type WalletCallPreparedCall,
  type WalletCallSubmitResult,
} from "./walletCallExecution";
import {
  createWalletCallBundleReviewRequest,
  type WalletCallNativeFlowPort,
} from "../domain/walletCallNative";
import {
  createWalletCallIntent,
  type WalletCallIntentCall,
} from "../domain/walletCallIntent";
import type { SecretAccount } from "../domain/account";
import type { Eip155ChainId, EvmChainConfig } from "../domain/chain";
import { formatBaseUnits } from "../domain/balance";
import type { RpcPort } from "../ports/rpc";
import type {
  NativeTransferSigningAuthorization,
  NativeTransferSigningRequest,
} from "../domain/nativeTransferExecution";
import type {
  ContractCallSigningAuthorization,
  ContractCallSigningRequest,
} from "../domain/contractCallExecution";
import type {
  NativeTransferSigningFlowPort,
  ContractCallSigningFlowPort,
} from "../ports/vault";
import type { NativeTransferPreflightRequest } from "./nativeTransferPreflight";

/** The exact selected secret account and public chain configuration at a fence. */
export interface WalletCallSelectedAuthority {
  readonly account: SecretAccount;
  readonly chain: EvmChainConfig;
}

export interface WalletCallPreparedAssociation {
  readonly bundleId: string;
  readonly callIndex: number;
  readonly operationId: `txop:${string}`;
}

export interface WalletCallQualifiedRuntimeDependencies {
  readonly database: SQLiteDatabase;
  readonly nowSeconds: () => number;
  readonly nowMs?: () => number;
  readonly randomBytes: (length: number) => Promise<Uint8Array>;
  readonly readRuntime: WalletCallExecutionDependencies["readRuntime"];
  readonly statusStore: WalletCallExecutionDependencies["statusStore"];
  /** Rereads selection; this is intentionally separate from the WC snapshot. */
  readonly readSelectedAuthority: (
    topic: string,
    chainId: Eip155ChainId,
  ) =>
    | WalletCallSelectedAuthority
    | Promise<WalletCallSelectedAuthority | undefined>
    | undefined;
  readonly createRpc: (chain: EvmChainConfig) => RpcPort;
  readonly walletCallNative: WalletCallNativeFlowPort;
  /** Must durably bind the just-created operation to this exact bundle call. */
  readonly associatePreparedCall: (
    input: WalletCallPreparedAssociation,
  ) => Promise<boolean | void>;
  /** Must submit only the durable operation named by the association. */
  readonly submitPreparedCall: (
    input: WalletCallPreparedAssociation,
  ) => Promise<WalletCallSubmitResult>;
  /** Test seams; production defaults call the canonical execution functions. */
  readonly executeNativeTransfer?: typeof executeNativeTransfer;
  readonly executeContractCall?: typeof executeContractCall;
}

interface SessionState {
  sessionId: string;
  bundleId: string;
}

const closeHooks = new WeakMap<
  WalletCallExecutionDependencies,
  () => Promise<void>
>();

function decimalValue(value: string, decimals: number): string | undefined {
  try {
    if (!/^0x(?:0|[1-9a-f][0-9a-f]*)$/.test(value)) return;
    const parsed = BigInt(value);
    return parsed > 0n ? formatBaseUnits(parsed, decimals) : undefined;
  } catch {
    return;
  }
}

function sameAuthority(
  selected: WalletCallSelectedAuthority,
  intent: { account: string; chainId: Eip155ChainId },
): boolean {
  return (
    selected.account.address === intent.account &&
    selected.chain.id === intent.chainId
  );
}

function sameSecretAccount(left: SecretAccount, right: SecretAccount): boolean {
  return (
    left.id === right.id &&
    left.type === right.type &&
    left.address === right.address &&
    left.vaultId === right.vaultId &&
    left.derivationPath === right.derivationPath
  );
}

function contractCandidates(
  intent: {
    identity: string;
    chainId: Eip155ChainId;
    account: string;
    expiresAt: number;
  },
  call: WalletCallIntentCall,
  account: string,
): readonly [Record<string, unknown>, readonly [Record<string, unknown>]] {
  return [
    {
      requestIdentity: intent.identity,
      approvedChainId: intent.chainId,
      approvedAccount: account,
      expiresAt: intent.expiresAt,
    },
    [
      {
        version: "2.0.0",
        chainId: `0x${BigInt(intent.chainId.slice("eip155:".length)).toString(16)}`,
        atomicRequired: false,
        from: account,
        calls: [{ to: call.to, data: call.data, value: call.value }],
      },
    ],
  ];
}

/**
 * Creates the coordinator dependencies for one native EIP-5792 session.
 * The returned object is qualified-only; it never exposes a generic signer.
 */
export function createWalletCallQualifiedRuntimeDependencies(
  request: WalletCallExecutionRequest,
  dependencies: WalletCallQualifiedRuntimeDependencies,
): WalletCallExecutionDependencies {
  let session: SessionState | undefined;

  const review: WalletCallExecutionDependencies["review"] = async (
    reviewInput,
  ) => {
    let selected = await dependencies.readSelectedAuthority(
      request.topic,
      reviewInput.chainId,
    );
    if (!selected || !sameAuthority(selected, reviewInput)) {
      return Object.freeze({ outcome: "rejected" });
    }
    let addressSafety;
    if (dependencies.walletCallNative.showsAddressSafety) {
      addressSafety = await assessOutboundAddresses(
        dependencies.database,
        selected.account.id,
        reviewInput.calls.flatMap((call) =>
          outboundAddressTargets(call.to, call.data, BigInt(call.value)),
        ),
        (dependencies.nowMs ?? (() => dependencies.nowSeconds() * 1_000))(),
      );
      const current = await dependencies.readSelectedAuthority(
        request.topic,
        reviewInput.chainId,
      );
      if (
        !current ||
        !sameAuthority(current, reviewInput) ||
        !sameSecretAccount(current.account, selected.account)
      )
        return Object.freeze({ outcome: "rejected" });
      selected = current;
    }
    const runtime = dependencies.readRuntime(request.topic);
    if (
      !runtime ||
      runtime.account.type === "watch" ||
      !sameSecretAccount(runtime.account, selected.account)
    ) {
      return Object.freeze({ outcome: "rejected" });
    }

    // Reconstruct the coordinator's intent so the canonical native constructor
    // receives the exact fingerprint, expiry, account, and call bytes.
    let intent;
    try {
      intent = createWalletCallIntent(
        {
          requestIdentity: reviewInput.identity,
          approvedChainId: reviewInput.chainId,
          approvedAccount: selected.account.address,
          expiresAt: reviewInput.expiresAt,
        },
        request.params,
        dependencies.nowSeconds(),
      );
    } catch {
      return Object.freeze({ outcome: "rejected" });
    }
    if (
      intent.account !== reviewInput.account ||
      intent.chainId !== reviewInput.chainId ||
      intent.calls.length !== reviewInput.calls.length ||
      intent.calls.some(
        (call, index) =>
          call.to !== reviewInput.calls[index]?.to ||
          call.value !== reviewInput.calls[index]?.value ||
          call.data !== reviewInput.calls[index]?.data,
      )
    ) {
      return Object.freeze({ outcome: "rejected" });
    }

    const nativeRequest = createWalletCallBundleReviewRequest({
      intent,
      signer: selected.account,
      chain: selected.chain,
      requesterLabel: reviewInput.requesterLabel,
      requesterUrl: reviewInput.requesterUrl,
      nowMs: (
        dependencies.nowMs ?? (() => dependencies.nowSeconds() * 1_000)
      )(),
    });
    const result = await dependencies.walletCallNative.reviewWalletCallBundle(
      nativeRequest,
      addressSafety,
    );
    if (result.outcome !== "approved")
      return Object.freeze({ outcome: "rejected" });
    session = Object.freeze({
      sessionId: result.sessionId,
      bundleId: reviewInput.id,
    });
    return Object.freeze({ outcome: "approved" });
  };

  const prepareCall: WalletCallExecutionDependencies["prepareCall"] = async ({
    intent,
    call,
    callIndex,
  }): Promise<WalletCallPrepareResult> => {
    const active = session;
    if (!active) return Object.freeze({ outcome: "not-sent" });
    const selected = await dependencies.readSelectedAuthority(
      request.topic,
      intent.chainId,
    );
    if (!selected || !sameAuthority(selected, intent))
      return Object.freeze({ outcome: "not-sent" });
    const runtime = dependencies.readRuntime(request.topic);
    if (
      !runtime ||
      runtime.account.type === "watch" ||
      !sameSecretAccount(runtime.account, selected.account)
    )
      return Object.freeze({ outcome: "not-sent" });
    const rpc = dependencies.createRpc(selected.chain);
    try {
      const nowMs =
        dependencies.nowMs ?? (() => dependencies.nowSeconds() * 1_000);
      const signNext: NativeTransferSigningFlowPort &
        ContractCallSigningFlowPort = {
        nativeTransfer: async (signingRequest: NativeTransferSigningRequest) =>
          (await dependencies.walletCallNative.signNextWalletCall({
            sessionId: active.sessionId,
            callIndex,
            request: signingRequest,
          })) as NativeTransferSigningAuthorization,
        contractCall: async (signingRequest: ContractCallSigningRequest) =>
          (await dependencies.walletCallNative.signNextWalletCall({
            sessionId: active.sessionId,
            callIndex,
            request: signingRequest,
          })) as ContractCallSigningAuthorization,
      };
      const amountDecimal =
        call.data === "0x"
          ? decimalValue(call.value, selected.chain.nativeCurrency.decimals)
          : undefined;
      let signed:
        NativeTransferSigningAuthorization | ContractCallSigningAuthorization;
      if (amountDecimal !== undefined) {
        const input: NativeTransferPreflightRequest = {
          signerId: selected.account.id,
          recipient: { kind: "address", address: call.to },
          amountDecimal,
        };
        signed = await (
          dependencies.executeNativeTransfer ?? executeNativeTransfer
        )(dependencies.database, rpc, signNext, input, {
          randomBytes: dependencies.randomBytes,
          nowMs,
          ...(request.recheckImmediatelyBeforeNative && {
            beforeNativeSigning: request.recheckImmediatelyBeforeNative,
          }),
        });
      } else if (call.data !== "0x") {
        const [authority, params] = contractCandidates(
          intent,
          call,
          selected.account.address,
        );
        signed = await (
          dependencies.executeContractCall ?? executeContractCall
        )(dependencies.database, rpc, signNext, authority, params, {
          randomBytes: dependencies.randomBytes,
          nowMs,
          ...(request.recheckImmediatelyBeforeNative && {
            beforeNativeSigning: request.recheckImmediatelyBeforeNative,
          }),
        });
      } else {
        return Object.freeze({ outcome: "not-sent" });
      }
      if (signed.outcome !== "signed")
        return Object.freeze({ outcome: "not-sent" });
      const association: WalletCallPreparedAssociation = Object.freeze({
        bundleId: active.bundleId,
        callIndex,
        operationId: signed.operationId,
      });
      if ((await dependencies.associatePreparedCall(association)) === false) {
        return Object.freeze({ outcome: "not-sent" });
      }
      return Object.freeze({
        outcome: "ready",
        operationId: signed.operationId,
        callIndex,
      });
    } catch {
      return Object.freeze({ outcome: "not-sent" });
    } finally {
      rpc.cancelPending();
    }
  };

  const submitPreparedCall: WalletCallExecutionDependencies["submitPreparedCall"] =
    async (prepared: WalletCallPreparedCall) => {
      const active = session;
      if (!active) return Object.freeze({ outcome: "not-sent" });
      return dependencies.submitPreparedCall(
        Object.freeze({
          bundleId: active.bundleId,
          callIndex: prepared.callIndex,
          operationId: prepared.operationId,
        }),
      );
    };

  const adapter = Object.freeze({
    nowSeconds: dependencies.nowSeconds,
    readRuntime: dependencies.readRuntime,
    statusStore: dependencies.statusStore,
    review,
    prepareCall,
    submitPreparedCall,
  });
  closeHooks.set(adapter, async () => {
    const active = session;
    session = undefined;
    if (active)
      await dependencies.walletCallNative.cancelWalletCallSession(
        active.sessionId,
      );
  });
  return adapter;
}

/** Runs one qualified bundle and always closes its native session explicitly. */
export async function executeQualifiedWalletCallsWithNativeSession(
  request: WalletCallExecutionRequest,
  dependencies: WalletCallQualifiedRuntimeDependencies,
): Promise<WalletCallExecutionResult> {
  const coordinator = createWalletCallQualifiedRuntimeDependencies(
    request,
    dependencies,
  );
  try {
    return await executeQualifiedWalletCalls(request, coordinator);
  } finally {
    await closeHooks.get(coordinator)?.();
  }
}
