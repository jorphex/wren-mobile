import { chainSigningProfile } from "../domain/chainSigningProfiles";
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
  type WalletConnectTransactionHandler,
  type WalletConnectWalletCallHandler,
} from "../adapters/walletConnect/client";
import type { SecretAccount } from "../domain/account";
import { MAX_CONTRACT_CALL_GAS_LIMIT } from "../domain/contractCallPreflight";
import { WALLETCONNECT_TRANSACTION_FIELDS } from "../domain/walletConnect";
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
import { ContractCallPreflightAuthorityError } from "./contractCallPreflight";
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
  readonly requestedGasLimit?: bigint;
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
 * Capture the fields Wren can bind to the exact review. A contract request's
 * gas limit must pass independent preflight. An EIP-1559 fee pair needs the
 * fee-edit proof. Nonce, type, access-list, and blob fields are unsupported.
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
  let requestedGasLimit: bigint | undefined;
  if (record.gas !== undefined) {
    if (
      rawData === "0x" ||
      typeof record.gas !== "string" ||
      record.gas.length > 8 ||
      !QUANTITY.test(record.gas)
    ) {
      return;
    }
    requestedGasLimit = BigInt(record.gas);
    if (
      requestedGasLimit === 0n ||
      requestedGasLimit > MAX_CONTRACT_CALL_GAS_LIMIT
    ) {
      return;
    }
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
    ...(requestedGasLimit !== undefined && { requestedGasLimit }),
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
  supportsChain: (chainId: string) => boolean,
): WalletConnectTransactionHandler {
  let active: AbortController | undefined;
  return Object.freeze({
    supportsChain(chainId: string) {
      return (
        supportsChain(chainId) &&
        chainSigningProfile(chainId, "contract-call") !== undefined &&
        chainSigningProfile(chainId, "native-transfer") !== undefined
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
      if (!parsed) {
        return Object.freeze({ outcome: "invalid-transaction" as const });
      }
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
      try {
        const executionOptions = {
          signal: controller.signal,
          ...(request.recheckImmediatelyBeforeNative && {
            beforeNativeSigning: request.recheckImmediatelyBeforeNative,
          }),
          ...(request.onSubmitting && {
            afterNativeSigning: request.onSubmitting,
          }),
        };
        const nativeInput = {
          signerId: request.account.id,
          expectedChainId: request.chainId,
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
              params,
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
                  params,
                  edit,
                  contractOptions,
                )
              : await executeAndSubmitContractCall(
                  database,
                  authority,
                  params,
                  contractOptions,
                );
          } else {
            result = await executeAndSubmitContractCall(
              database,
              authority,
              params,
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
          outcome: terminal?.outcome === "rejected" ? "rejected" : "failed",
        });
      } catch (error) {
        if (error instanceof ContractCallPreflightAuthorityError) {
          if (error.code === "gas-limit-out-of-range") {
            return Object.freeze({ outcome: "invalid-gas-limit" as const });
          }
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
