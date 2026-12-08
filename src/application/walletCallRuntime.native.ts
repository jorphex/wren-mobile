import { chainSigningProfile } from "../domain/chainSigningProfiles";
import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { RpcRouter } from "../adapters/rpc/router";
import {
  isBalanceAssetHidden,
  readGlobalBalancePrivacyPreference,
} from "../adapters/sqlite/balancePrivacyPreferences";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import {
  readEvmChainRegistry,
  readEvmChainRegistryInTransaction,
} from "../adapters/sqlite/chains";
import { createSqliteWalletCallStatusAdapter } from "../adapters/sqlite/walletCallStatusAdapter";
import {
  attachWalletCallOperation,
  readWalletCallOperationStatus,
} from "../adapters/sqlite/walletCallOperations";
import {
  type WalletConnectTransactionHandler,
  type WalletConnectWalletCallHandler,
} from "../adapters/walletConnect/client";
import type { WalletConnectTransaction } from "../domain/walletConnectTransaction";
import { editableWalletConnectApproval } from "../domain/walletConnectApproval";
import { formatUnits, keccak256, toUtf8Bytes } from "ethers";
import type { WalletCallOperationStatusResult } from "../domain/walletCallReceipt";
import { isWalletCallNativeSupportedChain } from "../domain/walletCallNative";
import {
  executeQualifiedWalletCallsWithNativeSession,
  type WalletCallPreparedAssociation,
  type WalletCallSelectedAuthority,
} from "./walletCallQualifiedRuntime.native";
import {
  cancelProductionTransactionExecution,
  executeAndSubmitContractCall,
  executeAndSubmitContractCallFeeEdit,
  executeAndSubmitNativeTransfer,
  executeAndSubmitNativeTransferFeeEdit,
  submitProductionSignedTransaction,
} from "./transactionExecutionRuntime.native";
import {
  createCurrentEip1559FeeEditPreparation,
  discardEip1559FeeEditSource,
  prepareContractCallFeeEditSource,
  prepareNativeTransferFeeEditSource,
  type Eip1559FeeEditReviewSource,
} from "./eip1559FeeEditRuntime.native";
import { ContractCallPreflightAuthorityError } from "./contractCallPreflight";
import { readErc20AssetBalance } from "./erc20AssetBalance";
import { beginWalletConnectSubmission } from "./walletConnectSubmissionProgress";
import {
  recoverWalletCallOperations,
  setWalletCallBundleProcessActive,
  setWalletCallScopeProcessActive,
} from "./walletCallRecovery";

export interface ProductionWalletCallHandlerOptions {
  readonly showStatus: (
    status: WalletCallOperationStatusResult,
  ) => Promise<void> | void;
  readonly supportsChain: (chainId: string) => boolean;
  readonly nowSeconds?: () => number;
  readonly nowMs?: () => number;
}

/**
 * Composes the qualification-only transport with SQLite status/outbox state.
 * Distribution remains unable to construct this handler because native status
 * must report both the explicit qualification build and wallet-call support.
 */
export function createProductionWalletCallHandler(
  database: SQLiteDatabase,
  options: ProductionWalletCallHandlerOptions,
): WalletConnectWalletCallHandler {
  const nowSeconds =
    options.nowSeconds ?? (() => Math.floor(Date.now() / 1_000));
  let generation = 0;
  const activeRouters = new Set<RpcRouter>();
  const activeControllers = new Set<AbortController>();

  const cancel = async () => {
    generation += 1;
    for (const controller of activeControllers) controller.abort();
    for (const router of activeRouters) router.cancelPending();
    await cancelProductionTransactionExecution();
  };

  const handler: WalletConnectWalletCallHandler = {
    supportsChain: (chainId) =>
      isWalletCallNativeSupportedChain(chainId) &&
      options.supportsChain(chainId),
    async executeSendCalls(request, readRuntime) {
      const status = await nativeVault.getStatus();
      if (status.canExecuteWalletCalls !== true) {
        return Object.freeze({ outcome: "unavailable" });
      }
      const admittedGeneration = generation;
      const controller = new AbortController();
      activeControllers.add(controller);
      const requestRouters = new Set<RpcRouter>();
      const current = () => generation === admittedGeneration;
      const durableStatusStore = createSqliteWalletCallStatusAdapter(database, {
        nowSeconds,
        randomBytes: getRandomBytesAsync,
      });
      let activeBundle:
        | Readonly<{
            scope: Parameters<typeof durableStatusStore.admit>[0];
            id: string;
          }>
        | undefined;
      const statusStore = Object.freeze({
        async admit(
          ...args: Parameters<typeof durableStatusStore.admit>
        ): ReturnType<typeof durableStatusStore.admit> {
          setWalletCallScopeProcessActive(args[0], true);
          try {
            const result = await durableStatusStore.admit(...args);
            if (result.state === "admitted") {
              activeBundle = Object.freeze({
                scope: args[0],
                id: result.status.id,
              });
              setWalletCallBundleProcessActive(args[0], result.status.id, true);
            }
            return result;
          } finally {
            setWalletCallScopeProcessActive(args[0], false);
          }
        },
        async settle(
          ...args: Parameters<typeof durableStatusStore.settle>
        ): ReturnType<typeof durableStatusStore.settle> {
          const result = await durableStatusStore.settle(...args);
          if (result.state === "updated") {
            setWalletCallBundleProcessActive(args[0], args[1], false);
            if (activeBundle?.id === args[1]) activeBundle = undefined;
          }
          return result;
        },
      });
      try {
        return await executeQualifiedWalletCallsWithNativeSession(request, {
          database,
          nowSeconds,
          ...(options.nowMs && { nowMs: options.nowMs }),
          randomBytes: getRandomBytesAsync,
          readRuntime: (topic) => (current() ? readRuntime(topic) : undefined),
          statusStore,
          async readSelectedAuthority(_topic, chainId) {
            if (!current()) return;
            let selected: WalletCallSelectedAuthority | undefined;
            await database.withExclusiveTransactionAsync(
              async (transaction) => {
                const accounts =
                  await readAccountRegistryInTransaction(transaction);
                const chains =
                  await readEvmChainRegistryInTransaction(transaction);
                const selectedAccount = accounts.selected;
                if (
                  !selectedAccount ||
                  selectedAccount.type === "watch" ||
                  chains.selected.id !== chainId
                ) {
                  return;
                }
                selected = Object.freeze({
                  account: selectedAccount,
                  chain: chains.selected,
                });
              },
            );
            return current() ? selected : undefined;
          },
          createRpc(chain) {
            const router = new RpcRouter({
              chainId: chain.id,
              endpoints: chain.rpcEndpoints,
            });
            activeRouters.add(router);
            requestRouters.add(router);
            return router;
          },
          walletCallNative: nativeVault,
          async associatePreparedCall(input: WalletCallPreparedAssociation) {
            if (!current()) return false;
            const runtime = readRuntime(request.topic);
            if (!runtime || runtime.account.type === "watch") return false;
            const scope = {
              topic: request.topic,
              account: runtime.account.address,
              chainId: request.chainId as `eip155:${string}`,
              authorityExpiresAt: request.expiresAt,
            };
            const result = await attachWalletCallOperation(database, {
              scope,
              id: input.bundleId,
              callIndex: input.callIndex,
              operationId: input.operationId,
              nowSeconds: nowSeconds(),
            });
            return result.state === "attached";
          },
          async submitPreparedCall(input) {
            if (!current()) return Object.freeze({ outcome: "not-sent" });
            const result = await submitProductionSignedTransaction(
              database,
              input.operationId,
              {
                signal: controller.signal,
                ...(options.nowMs && { nowMs: options.nowMs }),
              },
            );
            return Object.freeze({
              outcome:
                result.outcome === "submitted"
                  ? "submitted"
                  : result.outcome === "uncertain"
                    ? "uncertain"
                    : "not-sent",
            });
          },
        });
      } finally {
        if (activeBundle) {
          setWalletCallBundleProcessActive(
            activeBundle.scope,
            activeBundle.id,
            false,
          );
        }
        controller.abort();
        activeControllers.delete(controller);
        for (const router of requestRouters) {
          router.cancelPending();
          activeRouters.delete(router);
        }
      }
    },
    async readStatus(scope, id) {
      try {
        await recoverWalletCallOperations({
          database,
          nowSeconds,
          timeoutMs: 8_000,
          target: { scope, id },
        });
      } catch {
        // Durable status remains authoritative when current RPC evidence is
        // unavailable; a later bounded lookup or foreground pass retries.
      }
      return readWalletCallOperationStatus(database, scope, id, nowSeconds());
    },
    showStatus: options.showStatus,
    cancel,
  };
  return Object.freeze(handler);
}

async function requestedFeeEdit(
  database: SQLiteDatabase,
  source: Eip1559FeeEditReviewSource,
  fees: NonNullable<WalletConnectTransaction["fees"]>,
) {
  if (
    source.fees.maxFeePerGas === fees.maxFeePerGas &&
    source.fees.maxPriorityFeePerGas === fees.maxPriorityFeePerGas
  ) {
    return undefined;
  }
  return createCurrentEip1559FeeEditPreparation(
    database,
    source.operation.operationId,
    fees,
  );
}

function transactionHash(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return;
  const candidate = result as {
    readonly outcome?: unknown;
    readonly operation?: unknown;
  };
  if (
    candidate.outcome !== "submitted" ||
    !candidate.operation ||
    typeof candidate.operation !== "object"
  ) {
    return;
  }
  const hash = (candidate.operation as { readonly hash?: unknown }).hash;
  return typeof hash === "string" && /^0x[0-9a-f]{64}$/i.test(hash)
    ? hash
    : undefined;
}

function opaqueRequestIdentity(topic: string, id: number): string {
  // Durable/native review correlation needs stable local identity, not a
  // relay topic (which is an externally routable session identifier).
  const digest = keccak256(
    toUtf8Bytes(`wren.wc.transaction.v1:${topic}:${id}`),
  );
  return `wc:${digest.slice(2, 34)}:${id}`;
}

/**
 * Qualification-only EIP-1193 execution. It rebuilds either a native value
 * transfer or a single opaque contract call, then uses the existing native
 * review, durable outbox, and broadcast recovery boundary.
 */
export type WalletConnectApprovalReview = Readonly<
  NonNullable<ReturnType<typeof editableWalletConnectApproval>> & {
    chainName: string;
    expiresAt: number;
    loadBalance(): Promise<bigint | undefined>;
  }
>;

export type WalletConnectApprovalPresenter = (
  review: WalletConnectApprovalReview,
  signal: AbortSignal,
) => Promise<bigint | undefined>;

export function createProductionWalletConnectTransactionHandler(
  database: SQLiteDatabase,
  supportsChain: (chainId: string) => boolean,
  presentApproval?: WalletConnectApprovalPresenter,
): WalletConnectTransactionHandler {
  let active: AbortController | undefined;
  return Object.freeze({
    ...(presentApproval && { supportsApprovalEditor: true as const }),
    supportsChain(chainId: string) {
      return (
        supportsChain(chainId) &&
        chainSigningProfile(chainId, "contract-call") !== undefined
      );
    },
    async executeSendTransaction(
      request: Parameters<
        WalletConnectTransactionHandler["executeSendTransaction"]
      >[0],
    ) {
      const status = await nativeVault.getStatus();
      if (
        status.canSignNativeTransfer !== true &&
        status.canSignContractCall !== true
      ) {
        return Object.freeze({ outcome: "unavailable" as const });
      }
      const parsed = request.transaction;
      if (parsed.fees && status.canEditEip1559Fees !== true) {
        return Object.freeze({ outcome: "unavailable" as const });
      }
      let registry = await readEvmChainRegistry(database).catch(
        () => undefined,
      );
      if (!registry || !supportsChain(request.chainId)) {
        return Object.freeze({ outcome: "unavailable" as const });
      }
      if (registry.selected.id !== request.chainId) {
        if (!request.selectNetwork)
          return Object.freeze({ outcome: "select-network" as const });
        const selection = await request.selectNetwork();
        if (selection === "rejected")
          return Object.freeze({ outcome: "rejected" as const });
        if (selection !== "approved")
          return Object.freeze({ outcome: "unavailable" as const });
        registry = await readEvmChainRegistry(database).catch(() => undefined);
        if (
          registry?.selected.id !== request.chainId ||
          !supportsChain(request.chainId)
        ) {
          return Object.freeze({ outcome: "unavailable" as const });
        }
      }
      active?.abort();
      const controller = new AbortController();
      active = controller;
      let feeSource: Eip1559FeeEditReviewSource | undefined;
      let finishSubmission: (() => void) | undefined;
      let nonceMismatch = false;
      try {
        const chain = registry.selected;
        const approval =
          request.authorizeApproval &&
          presentApproval &&
          editableWalletConnectApproval(chain.id, parsed);
        let reviewedData = parsed.data;
        if (request.authorizeApproval) {
          if (
            !approval ||
            !presentApproval ||
            status.canSignContractCall !== true
          )
            return Object.freeze({ outcome: "unavailable" as const });
          const scope = {
            accountId: request.account.id,
            chainId: chain.id,
            assetId: approval.token.assetId,
          };
          const balanceVisible = async () =>
            !controller.signal.aborted &&
            (await readGlobalBalancePrivacyPreference(database)) ===
              "visible" &&
            !(await isBalanceAssetHidden(database, scope));
          const approvalAmount = await presentApproval(
            {
              ...approval,
              chainName: chain.name,
              expiresAt: request.expiresAt,
              async loadBalance() {
                if (!(await balanceVisible())) return;
                const snapshot = await readErc20AssetBalance(
                  new RpcRouter({
                    chainId: chain.id,
                    endpoints: chain.rpcEndpoints,
                    readSessionTimeoutMs: 8_000,
                  }),
                  request.account,
                  chain,
                  approval.token,
                  { signal: controller.signal },
                );
                return (await balanceVisible())
                  ? snapshot.baseUnits
                  : undefined;
              },
            },
            controller.signal,
          );
          if (approvalAmount === undefined || controller.signal.aborted)
            return Object.freeze({ outcome: "rejected" as const });
          reviewedData = await request.authorizeApproval(approvalAmount);
          if (controller.signal.aborted)
            return Object.freeze({ outcome: "rejected" as const });
        }
        const executionOptions = {
          signal: controller.signal,
          beforeNativeSigning: async (nonce: string) => {
            if (parsed.nonce !== undefined && parsed.nonce !== BigInt(nonce)) {
              nonceMismatch = true;
              throw new Error("WalletConnect transaction nonce changed");
            }
            await request.recheckImmediatelyBeforeNative?.();
          },
          afterNativeSigning: (operationId: string) => {
            finishSubmission = beginWalletConnectSubmission(operationId);
            request.onSubmitting?.(operationId);
          },
        };
        const authority = {
          requestIdentity: opaqueRequestIdentity(request.topic, request.id),
          approvedChainId: request.chainId,
          approvedAccount: request.account.address,
          expiresAt: request.expiresAt,
        };
        const call = {
          to: parsed.to,
          value: `0x${parsed.value.toString(16)}`,
          data: reviewedData,
        };
        let result;
        if (
          parsed.to !== null &&
          parsed.data === "0x" &&
          status.canSignNativeTransfer === true &&
          chainSigningProfile(request.chainId, "native-transfer") !== undefined
        ) {
          const nativeInput = {
            signerId: request.account.id,
            expectedChainId: request.chainId,
            recipient: { kind: "address" as const, address: parsed.to },
            amountDecimal: formatUnits(
              parsed.value,
              registry.selected.nativeCurrency.decimals,
            ),
          };
          if (parsed.fees) {
            feeSource = await prepareNativeTransferFeeEditSource(
              database,
              nativeInput,
              { signal: controller.signal },
            );
            const edit = await requestedFeeEdit(
              database,
              feeSource,
              parsed.fees,
            );
            result = edit
              ? await executeAndSubmitNativeTransferFeeEdit(
                  database,
                  nativeInput,
                  edit,
                  executionOptions,
                )
              : await executeAndSubmitNativeTransfer(
                  database,
                  nativeInput,
                  executionOptions,
                );
          } else {
            result = await executeAndSubmitNativeTransfer(
              database,
              nativeInput,
              executionOptions,
            );
          }
        } else if (
          parsed.data !== "0x" &&
          status.canSignContractCall === true
        ) {
          const contractOptions = {
            ...executionOptions,
            ...(parsed.requestedGasLimit !== undefined && {
              requestedGasLimit: parsed.requestedGasLimit,
            }),
          };
          if (parsed.fees) {
            feeSource = await prepareContractCallFeeEditSource(
              database,
              authority,
              call,
              contractOptions,
            );
            const edit = await requestedFeeEdit(
              database,
              feeSource,
              parsed.fees,
            );
            result = edit
              ? await executeAndSubmitContractCallFeeEdit(
                  database,
                  authority,
                  call,
                  edit,
                  contractOptions,
                )
              : await executeAndSubmitContractCall(
                  database,
                  authority,
                  call,
                  contractOptions,
                );
          } else {
            result = await executeAndSubmitContractCall(
              database,
              authority,
              call,
              contractOptions,
            );
          }
        }
        const hash = transactionHash(result);
        if (hash) {
          return Object.freeze({
            outcome: "submitted" as const,
            transactionHash: hash,
          });
        }
        const terminal = result as { readonly outcome?: unknown } | undefined;
        if (
          terminal?.outcome === "uncertain" ||
          terminal?.outcome === "signed-not-submitted"
        ) {
          return Object.freeze({ outcome: "uncertain" as const });
        }
        return Object.freeze({
          outcome:
            terminal?.outcome === "rejected"
              ? "rejected"
              : terminal?.outcome === "expired"
                ? "expired"
                : terminal?.outcome === "interrupted"
                  ? "interrupted"
                  : "failed",
        });
      } catch (error) {
        if (nonceMismatch)
          return Object.freeze({ outcome: "invalid-transaction" as const });
        if (error instanceof ContractCallPreflightAuthorityError) {
          return Object.freeze({
            outcome: "failed" as const,
            reason:
              error.code === "pending-nonce-mismatch"
                ? ("pending-nonce-mismatch" as const)
                : ("preflight" as const),
          });
        }
        return Object.freeze({ outcome: "failed" as const });
      } finally {
        finishSubmission?.();
        if (feeSource) {
          await discardEip1559FeeEditSource(
            database,
            feeSource.operation.operationId,
          ).catch(() => undefined);
        }
        if (active === controller) active = undefined;
      }
    },
    async cancel() {
      active?.abort();
      active = undefined;
      await cancelProductionTransactionExecution();
    },
  });
}
