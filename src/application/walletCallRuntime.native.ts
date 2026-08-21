import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { RpcRouter } from "../adapters/rpc/router";
import { readAccountRegistryInTransaction } from "../adapters/sqlite/accountRegistry";
import { readEvmChainRegistryInTransaction } from "../adapters/sqlite/chains";
import { createSqliteWalletCallStatusAdapter } from "../adapters/sqlite/walletCallStatusAdapter";
import {
  attachWalletCallOperation,
  readWalletCallOperationStatus,
} from "../adapters/sqlite/walletCallOperations";
import type { WalletConnectWalletCallHandler } from "../adapters/walletConnect/client";
import type { WalletCallOperationStatusResult } from "../domain/walletCallReceipt";
import { isWalletCallNativeSupportedChain } from "../domain/walletCallNative";
import {
  executeQualifiedWalletCallsWithNativeSession,
  type WalletCallPreparedAssociation,
  type WalletCallSelectedAuthority,
} from "./walletCallQualifiedRuntime.native";
import {
  cancelProductionTransactionExecution,
  submitProductionSignedTransaction,
} from "./transactionExecutionRuntime.native";
import {
  recoverWalletCallOperations,
  setWalletCallBundleProcessActive,
  setWalletCallScopeProcessActive,
} from "./walletCallRecovery";

export interface ProductionWalletCallHandlerOptions {
  readonly showStatus: (
    status: WalletCallOperationStatusResult,
  ) => Promise<void> | void;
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
    supportsChain: isWalletCallNativeSupportedChain,
    async executeSendCalls(request, readRuntime) {
      const status = await nativeVault.getStatus();
      if (
        status.qualificationBuild !== true ||
        status.canExecuteWalletCalls !== true
      ) {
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
