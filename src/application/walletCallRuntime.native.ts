import { getRandomBytesAsync } from "expo-crypto";
import type { SQLiteDatabase } from "expo-sqlite";

import { nativeVault } from "../adapters/nativeVault/vault";
import { RpcRouter } from "../adapters/rpc/router";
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
  type WalletConnectChainHandler,
  type WalletConnectTransactionHandler,
  type WalletConnectWalletCallHandler,
} from "../adapters/walletConnect/client";
import type { SecretAccount } from "../domain/account";
import { WALLETCONNECT_TRANSACTION_FIELDS } from "../domain/walletConnect";
import { canonicalizeEip155ChainId, type Eip155ChainId } from "../domain/chain";
import {
  getAddress,
  formatUnits,
  keccak256,
  toUtf8Bytes,
  ZeroAddress,
} from "ethers";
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
import { selectActiveChain } from "./chainRegistry";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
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

const EIP155 = /^eip155:([1-9][0-9]*)$/;
const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const TRANSACTION_KEYS = new Set(WALLETCONNECT_TRANSACTION_FIELDS);

type WalletConnectTransaction = Readonly<{
  readonly to: string;
  readonly value: bigint;
  readonly data: `0x${string}`;
  readonly fees?: Readonly<{
    readonly maxFeePerGas: bigint;
    readonly maxPriorityFeePerGas: bigint;
  }>;
}>;

function exactRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  try {
    const prototype = Object.getPrototypeOf(value);
    const keys = Reflect.ownKeys(value);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.some((key) => typeof key !== "string")
    ) {
      return;
    }
    const output = Object.create(null) as Record<string, unknown>;
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) return;
      output[key as string] = descriptor.value;
    }
    return output;
  } catch {
    return;
  }
}

function chainQuantity(chainId: string): `0x${string}` | undefined {
  const match = EIP155.exec(chainId);
  if (!match?.[1]) return;
  return `0x${BigInt(match[1]).toString(16)}`;
}

/**
 * Captures exactly the safe subset Wren can faithfully rebuild. Wallet-supplied
 * Nonce, gas, type, access-list, and blob semantics are rejected rather than
 * silently replaced. An exact EIP-1559 fee pair is admitted only through the
 * independent fee-edit proof and protected review.
 */
function parseWalletConnectTransaction(
  candidate: unknown,
  account: SecretAccount,
  chainId: string,
): WalletConnectTransaction | undefined {
  if (!Array.isArray(candidate) || candidate.length !== 1) return;
  const record = exactRecord(candidate[0]);
  if (
    !record ||
    Object.keys(record).some((key) => !TRANSACTION_KEYS.has(key))
  ) {
    return;
  }
  if (typeof record.to !== "string") return;
  let to: string;
  try {
    to = getAddress(record.to);
  } catch {
    return;
  }
  if (to === ZeroAddress) return;
  if (record.from !== undefined) {
    if (typeof record.from !== "string") return;
    try {
      if (
        getAddress(record.from).toLowerCase() !== account.address.toLowerCase()
      ) {
        return;
      }
    } catch {
      return;
    }
  }
  const expectedChain = chainQuantity(chainId);
  if (!expectedChain) return;
  if (record.chainId !== undefined && record.chainId !== expectedChain) return;
  const rawValue = record.value ?? "0x0";
  if (typeof rawValue !== "string" || !QUANTITY.test(rawValue)) return;
  let value: bigint;
  try {
    value = BigInt(rawValue);
  } catch {
    return;
  }
  if (value < 0n || value > (1n << 256n) - 1n) return;
  const rawData = record.data ?? "0x";
  if (
    typeof rawData !== "string" ||
    rawData.length > 1_538 ||
    !DATA.test(rawData)
  ) {
    return;
  }
  const hasMaximum = record.maxFeePerGas !== undefined;
  const hasPriority = record.maxPriorityFeePerGas !== undefined;
  if (hasMaximum !== hasPriority) return;
  let fees:
    | Readonly<{
        maxFeePerGas: bigint;
        maxPriorityFeePerGas: bigint;
      }>
    | undefined;
  if (hasMaximum && hasPriority) {
    if (
      typeof record.maxFeePerGas !== "string" ||
      !QUANTITY.test(record.maxFeePerGas) ||
      typeof record.maxPriorityFeePerGas !== "string" ||
      !QUANTITY.test(record.maxPriorityFeePerGas)
    ) {
      return;
    }
    const maxFeePerGas = BigInt(record.maxFeePerGas);
    const maxPriorityFeePerGas = BigInt(record.maxPriorityFeePerGas);
    if (
      maxFeePerGas === 0n ||
      maxPriorityFeePerGas > maxFeePerGas ||
      maxFeePerGas > (1n << 256n) - 1n
    ) {
      return;
    }
    fees = Object.freeze({ maxFeePerGas, maxPriorityFeePerGas });
  }
  return Object.freeze({
    to,
    value,
    data: rawData as `0x${string}`,
    ...(fees === undefined ? {} : { fees }),
  });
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
export function createProductionWalletConnectTransactionHandler(
  database: SQLiteDatabase,
): WalletConnectTransactionHandler {
  let active: AbortController | undefined;
  return Object.freeze({
    supportsChain(chainId: string) {
      return (
        chainId === "eip155:1" ||
        chainId === "eip155:8453" ||
        chainId === "eip155:11155111"
      );
    },
    async executeSendTransaction(
      request: Parameters<
        WalletConnectTransactionHandler["executeSendTransaction"]
      >[0],
    ) {
      const status = await nativeVault.getStatus();
      if (status.qualificationBuild !== true)
        return Object.freeze({ outcome: "unavailable" as const });
      const parsed = parseWalletConnectTransaction(
        request.params,
        request.account,
        request.chainId,
      );
      if (!parsed) return Object.freeze({ outcome: "rejected" as const });
      if (parsed.fees && status.canEditEip1559Fees !== true) {
        return Object.freeze({ outcome: "unavailable" as const });
      }
      const registry = await readEvmChainRegistry(database).catch(
        () => undefined,
      );
      if (
        !registry ||
        registry.selected.id !== request.chainId ||
        !registry.selected.enabled
      ) {
        return Object.freeze({ outcome: "unavailable" as const });
      }
      active?.abort();
      const controller = new AbortController();
      active = controller;
      let feeSource: Eip1559FeeEditReviewSource | undefined;
      try {
        const executionOptions = {
          signal: controller.signal,
          ...(request.recheckImmediatelyBeforeNative && {
            beforeNativeSigning: request.recheckImmediatelyBeforeNative,
          }),
        };
        const nativeInput = {
          signerId: request.account.id,
          recipient: { kind: "address" as const, address: parsed.to },
          amountDecimal: formatUnits(
            parsed.value,
            registry.selected.nativeCurrency.decimals,
          ),
        };
        const authority = {
          requestIdentity: opaqueRequestIdentity(request.topic, request.id),
          approvedChainId: request.chainId,
          approvedAccount: request.account.address,
          expiresAt: request.expiresAt,
        };
        const params = [
          {
            version: "2.0.0",
            chainId: chainQuantity(request.chainId),
            atomicRequired: false,
            from: request.account.address,
            calls: [
              {
                to: parsed.to,
                value: `0x${parsed.value.toString(16)}`,
                data: parsed.data,
              },
            ],
          },
        ];
        let result;
        if (parsed.data === "0x" && status.canSignNativeTransfer === true) {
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
          if (parsed.fees) {
            feeSource = await prepareContractCallFeeEditSource(
              database,
              authority,
              params,
              { signal: controller.signal },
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
                  params,
                  edit,
                  executionOptions,
                )
              : await executeAndSubmitContractCall(
                  database,
                  authority,
                  params,
                  executionOptions,
                );
          } else {
            result = await executeAndSubmitContractCall(
              database,
              authority,
              params,
              executionOptions,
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
          outcome: terminal?.outcome === "rejected" ? "rejected" : "failed",
        });
      } catch {
        return Object.freeze({ outcome: "failed" as const });
      } finally {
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

/** WC may select only an already-enabled local chain after an explicit review. */
export function createProductionWalletConnectChainHandler(
  database: SQLiteDatabase,
  options: Readonly<{
    readonly confirmSwitch: (
      review: Readonly<{
        readonly requester: Readonly<{
          readonly label: string;
          readonly url: string | null;
        }>;
        readonly chainId: Eip155ChainId;
        readonly chainName: string;
      }>,
    ) => Promise<boolean>;
  }>,
): WalletConnectChainHandler {
  return Object.freeze({
    async switchChain(
      request: Parameters<WalletConnectChainHandler["switchChain"]>[0],
    ) {
      const params = request.params;
      if (!Array.isArray(params) || params.length !== 1) return "invalid";
      const candidate = exactRecord(params[0]);
      if (
        !candidate ||
        Object.keys(candidate).length !== 1 ||
        typeof candidate.chainId !== "string" ||
        !QUANTITY.test(candidate.chainId)
      )
        return "invalid";
      let chainId: Eip155ChainId;
      try {
        chainId = canonicalizeEip155ChainId(
          `eip155:${BigInt(candidate.chainId).toString(10)}`,
        );
      } catch {
        return "invalid";
      }
      const registry = await readEvmChainRegistry(database).catch(
        () => undefined,
      );
      const chain = registry?.chains.find(
        (candidate) => candidate.id === chainId && candidate.enabled,
      );
      if (!chain) return "unknown-chain";
      if (
        !(await options
          .confirmSwitch(
            Object.freeze({
              requester: request.requester,
              chainId,
              chainName: chain.name,
            }),
          )
          .catch(() => false))
      ) {
        return "rejected";
      }
      await selectActiveChain(
        database,
        nativeAuthorityCoordinator,
        chainId,
      ).catch(() => undefined);
      return (await readEvmChainRegistry(database).catch(() => undefined))
        ?.selected.id === chainId
        ? "approved"
        : "unavailable";
    },
  });
}
