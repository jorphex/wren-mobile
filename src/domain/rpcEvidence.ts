import type { RpcReferenceBlock } from "../ports/rpc";
import { MAX_CONTRACT_RUNTIME_CODE_BYTES } from "./contractCallLimits";
import type {
  TransactionActivity,
  TransactionReceiptEvidence,
} from "./transactionActivity";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/;
const HASH = /^0x[0-9a-f]{64}$/;
const DATA = /^0x(?:[0-9a-f]{2})*$/;
const MAX_RETURN_DATA_BYTES = 8 * 1_024;
const MAX_SIMULATION_LOGS = 256;
const MAX_PREVIEW_TOKENS = 8;
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const DEPOSIT_TOPIC =
  "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const WITHDRAWAL_TOPIC =
  "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
const TOPIC_ADDRESS = /^0x0{24}[0-9a-f]{40}$/;
const TOKEN_ADDRESS = /^0x[0-9a-f]{40}$/;
const NATIVE_TRACE_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const NATIVE_PROTOCOL_ADDRESS = "0xfffffffffffffffffffffffffffffffffffffffe";
const MAX_UINT256 = (1n << 256n) - 1n;
const WETH9_CONTRACTS = new Map([
  ["eip155:1", "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"],
  ["eip155:8453", "0x4200000000000000000000000000000000000006"],
]);
export function isWeth9Contract(chainId: string, address: string): boolean {
  return WETH9_CONTRACTS.get(chainId) === address.toLowerCase();
}

const WETH_WITHDRAW_CALL = /^0x2e1a7d4d[0-9a-f]{64}$/u;

export interface SimulatedTokenChange {
  readonly token: string;
  readonly delta: string;
}

export interface RpcBalanceChanges {
  readonly tokens: readonly SimulatedTokenChange[];
  readonly omittedTokenChanges?: number;
  /** Net native transfers, excluding the network fee. */
  readonly nativeDelta?: string;
}

export type SimulatedBalanceChanges = RpcBalanceChanges;

export interface ReceiptBalanceChanges extends RpcBalanceChanges {
  readonly zeroTokenChanges?: readonly string[];
}

export function parseRpcReferenceBlock(
  number: unknown,
  hash: unknown,
): RpcReferenceBlock {
  if (
    typeof number !== "string" ||
    !/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/.test(number) ||
    typeof hash !== "string" ||
    !HASH.test(hash)
  ) {
    throw new Error("Invalid RPC reference block");
  }
  return Object.freeze({ number, hash });
}

export function matchesRpcReferenceBlock(
  block: unknown,
  reference: RpcReferenceBlock,
): boolean {
  try {
    const { numberText, hash } = parseRpcBlockAnchor(block);
    return numberText === reference.number && hash === reference.hash;
  } catch {
    return false;
  }
}

export function anchoredStateSelector(blockHash: string) {
  return Object.freeze({ blockHash, requireCanonical: true as const });
}

function isQuantity(value: unknown): value is `0x${string}` {
  return typeof value === "string" && QUANTITY.test(value);
}

export function parseRpcQuantity(candidate: unknown): bigint {
  if (!isQuantity(candidate)) throw new Error("Invalid RPC quantity");
  return BigInt(candidate);
}

export function captureRpcRecord(candidate: unknown): Record<string, unknown> {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    throw new Error("Invalid RPC block");
  }
  const prototype = Object.getPrototypeOf(candidate);
  const keys = Reflect.ownKeys(candidate);
  if (
    (prototype !== Object.prototype && prototype !== null) ||
    keys.length > 128 ||
    keys.some((key) => typeof key !== "string")
  ) {
    throw new Error("Invalid RPC block");
  }
  const record: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(candidate, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) {
      throw new Error("Invalid RPC block");
    }
    record[key as string] = descriptor.value;
  }
  return record;
}

export function parseRpcBlockAnchor(candidate: unknown) {
  const { number: numberText, hash } = captureRpcRecord(candidate);
  if (!isQuantity(numberText) || typeof hash !== "string" || !HASH.test(hash)) {
    throw new Error("Invalid RPC block");
  }
  return Object.freeze({
    number: BigInt(numberText),
    numberText,
    hash: hash as `0x${string}`,
  });
}

function captureRpcArray(
  candidate: unknown,
  expectedLength: number | undefined,
  maximumLength: number,
): readonly unknown[] {
  try {
    if (
      !Array.isArray(candidate) ||
      Object.getPrototypeOf(candidate) !== Array.prototype
    ) {
      throw new Error("array");
    }
    const lengthDescriptor = Object.getOwnPropertyDescriptor(
      candidate,
      "length",
    );
    if (
      !lengthDescriptor ||
      lengthDescriptor.enumerable ||
      !("value" in lengthDescriptor) ||
      !Number.isSafeInteger(lengthDescriptor.value) ||
      lengthDescriptor.value < 0 ||
      lengthDescriptor.value > maximumLength ||
      (expectedLength !== undefined &&
        lengthDescriptor.value !== expectedLength)
    ) {
      throw new Error("array");
    }
    const length = lengthDescriptor.value as number;
    const keys = Reflect.ownKeys(candidate);
    if (
      keys.length !== length + 1 ||
      keys.some(
        (key) =>
          key !== "length" &&
          (typeof key !== "string" ||
            !/^(?:0|[1-9][0-9]*)$/.test(key) ||
            Number(key) >= length),
      )
    ) {
      throw new Error("array");
    }
    const captured: unknown[] = [];
    for (let index = 0; index < length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(
        candidate,
        String(index),
      );
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw new Error("array");
      }
      captured.push(descriptor.value);
    }
    return Object.freeze(captured);
  } catch {
    throw new Error("Invalid RPC result");
  }
}

function accountLogTopic(account: string): string {
  return "0x" + account.slice(2).toLowerCase().padStart(64, "0");
}

function addTransferEvent(
  balances: Map<string, bigint>,
  log: Record<string, unknown>,
  accountTopic: string,
  keepSelfTransfers = false,
) {
  const { address, topics, data } = log;
  if (
    typeof address !== "string" ||
    !TOKEN_ADDRESS.test(address) ||
    typeof data !== "string" ||
    data.length !== 66 ||
    !HASH.test(data)
  )
    return;
  const [signature, from, to] = captureRpcArray(topics, 3, 3);
  if (
    signature !== TRANSFER_TOPIC ||
    typeof from !== "string" ||
    !TOPIC_ADDRESS.test(from) ||
    typeof to !== "string" ||
    !TOPIC_ADDRESS.test(to) ||
    (from !== accountTopic && to !== accountTopic) ||
    (from === to && !keepSelfTransfers)
  )
    return;
  const delta =
    from === to ? 0n : BigInt(data) * (from === accountTopic ? -1n : 1n);
  balances.set(address, (balances.get(address) ?? 0n) + delta);
}

function summarizeBalanceChanges(
  balances: ReadonlyMap<string, bigint>,
  nativeDelta: bigint | undefined,
): RpcBalanceChanges {
  const tokens = [...balances].filter(
    ([, delta]) =>
      delta !== 0n && delta >= -MAX_UINT256 && delta <= MAX_UINT256,
  );
  const omittedTokenChanges = tokens.length - MAX_PREVIEW_TOKENS;
  return Object.freeze({
    tokens: Object.freeze(
      tokens
        .sort((left, right) => Number(left[1] > 0n) - Number(right[1] > 0n))
        .slice(0, MAX_PREVIEW_TOKENS)
        .map(([token, delta]) =>
          Object.freeze({ token, delta: delta.toString() }),
        ),
    ),
    ...(omittedTokenChanges > 0 && { omittedTokenChanges }),
    ...(nativeDelta !== undefined &&
      nativeDelta >= -MAX_UINT256 &&
      nativeDelta <= MAX_UINT256 && {
        nativeDelta: nativeDelta.toString(),
      }),
  });
}

/** Net transfers involving the signer. Event and trace data are advisory. */
function simulatedBalanceChanges(
  logs: readonly unknown[],
  account: string,
): SimulatedBalanceChanges {
  const accountTopic = accountLogTopic(account);
  const balances = new Map<string, bigint>();
  for (const candidate of logs) {
    try {
      const log = captureRpcRecord(candidate);
      if (log.removed !== true) addTransferEvent(balances, log, accountTopic);
    } catch {
      // Unrelated or malformed events do not invalidate the signing proof.
    }
  }
  // Some clients return both EIP-7708 logs and their legacy synthetic traces.
  const nativeDelta =
    balances.get(NATIVE_PROTOCOL_ADDRESS) ?? balances.get(NATIVE_TRACE_ADDRESS);
  balances.delete(NATIVE_PROTOCOL_ADDRESS);
  balances.delete(NATIVE_TRACE_ADDRESS);
  return summarizeBalanceChanges(balances, nativeDelta);
}

function wrappedEtherDelta(
  calldata: string,
  value: bigint,
): bigint | undefined {
  if (value > 0n && (calldata === "0x" || calldata === "0xd0e30db0"))
    return value;
  if (value === 0n && WETH_WITHDRAW_CALL.test(calldata)) {
    return -BigInt(`0x${calldata.slice(10)}`);
  }
  return undefined;
}

export function readReceiptBalanceChanges(
  candidate: unknown,
  receipt: TransactionReceiptEvidence,
  activity: Pick<
    TransactionActivity,
    "chainId" | "kind" | "from" | "to" | "valueBaseUnits"
  > &
    Readonly<{ calldata: string; nitro: boolean }>,
): ReceiptBalanceChanges | undefined {
  if (receipt.status !== 1) return;
  try {
    const { logs, gasUsed, gasUsedForL1 } = captureRpcRecord(candidate);
    const events = captureRpcArray(logs, undefined, MAX_SIMULATION_LOGS);
    const account = accountLogTopic(activity.from);
    const wrapper = WETH9_CONTRACTS.get(activity.chainId);
    const expectedWrappedDelta =
      activity.to.toLowerCase() === wrapper
        ? wrappedEtherDelta(activity.calldata, activity.valueBaseUnits)
        : undefined;
    const balances = new Map<string, bigint>();
    const seen = new Set<bigint>();
    let wrappedDelta: bigint | undefined;
    for (const event of events) {
      try {
        const log = captureRpcRecord(event);
        if (
          log.removed === true ||
          log.transactionHash !== receipt.transactionHash ||
          log.blockHash !== receipt.blockHash ||
          log.blockNumber !== receipt.blockNumber ||
          log.address === NATIVE_TRACE_ADDRESS
        )
          continue;
        const index = parseRpcQuantity(log.logIndex);
        if (seen.has(index)) return;
        seen.add(index);
        if (
          expectedWrappedDelta !== undefined &&
          log.address === wrapper &&
          Array.isArray(log.topics) &&
          log.topics.length === 2 &&
          typeof log.data === "string" &&
          log.data.length === 66 &&
          HASH.test(log.data)
        ) {
          const [signature, owner] = captureRpcArray(log.topics, 2, 2);
          const amount = BigInt(log.data);
          const delta =
            signature === DEPOSIT_TOPIC
              ? amount
              : signature === WITHDRAWAL_TOPIC
                ? -amount
                : undefined;
          if (
            owner !== account ||
            amount === 0n ||
            delta !== expectedWrappedDelta
          )
            continue;
          if (wrappedDelta !== undefined) return;
          wrappedDelta = delta;
          continue;
        }
        addTransferEvent(balances, log, account, true);
      } catch {
        // The receipt remains valid even if a movement cannot be decoded.
      }
    }
    let nativeDelta = balances.get(NATIVE_PROTOCOL_ADDRESS);
    balances.delete(NATIVE_PROTOCOL_ADDRESS);
    if (wrapper && wrappedDelta !== undefined) {
      // WETH9 emits Deposit or Withdrawal instead of a mint or burn Transfer.
      const transferDelta = balances.get(wrapper);
      if (
        (transferDelta !== undefined && transferDelta !== wrappedDelta) ||
        (nativeDelta !== undefined && nativeDelta !== -wrappedDelta)
      )
        return;
      balances.set(wrapper, wrappedDelta);
      nativeDelta ??= -wrappedDelta;
    }
    const usedIntrinsicGas = activity.nitro
      ? isQuantity(gasUsed) &&
        isQuantity(gasUsedForL1) &&
        BigInt(gasUsed) - BigInt(gasUsedForL1) === 21_000n
      : gasUsed === "0x5208";
    if (usedIntrinsicGas && activity.kind === "native-transfer") {
      // Empty calldata and intrinsic gas only leave no gas for internal transfers.
      nativeDelta ??=
        activity.from === activity.to ? 0n : -activity.valueBaseUnits;
    }
    const changes = summarizeBalanceChanges(balances, nativeDelta);
    const zeroTokenChanges = [...balances]
      .flatMap(([token, delta]) => (delta === 0n ? [token] : []))
      .sort();
    return zeroTokenChanges.length
      ? Object.freeze({
          ...changes,
          zeroTokenChanges: Object.freeze(zeroTokenChanges),
        })
      : changes;
  } catch {
    return;
  }
}

export class RpcSimulationFailedError extends Error {}

/** Keep execution evidence separate from any preview derived from the same call. */
export function parseRpcTransactionSimulation(
  candidate: unknown,
  creation = false,
  previewAccount?: string,
) {
  const returnLimit = creation
    ? MAX_CONTRACT_RUNTIME_CODE_BYTES
    : MAX_RETURN_DATA_BYTES;
  const blocks = captureRpcArray(candidate, 1, 1);
  const block = captureRpcRecord(blocks[0]);
  const { hash, parentHash, number } = block;
  if (
    typeof hash !== "string" ||
    hash.length !== 66 ||
    !HASH.test(hash) ||
    typeof parentHash !== "string" ||
    parentHash.length !== 66 ||
    !HASH.test(parentHash)
  ) {
    throw new Error("Invalid simulation block");
  }
  const calls = captureRpcArray(block.calls, 1, 1);
  const call = captureRpcRecord(calls[0]);
  if (
    (call.status !== "0x0" && call.status !== "0x1") ||
    typeof call.returnData !== "string" ||
    call.returnData.length > returnLimit * 2 + 2 ||
    !DATA.test(call.returnData)
  ) {
    throw new Error("Invalid simulation result");
  }
  const blockNumber = `0x${parseRpcQuantity(number).toString(16)}` as const;
  const gasUsed = `0x${parseRpcQuantity(call.gasUsed).toString(16)}` as const;
  if (call.status === "0x0")
    throw new RpcSimulationFailedError("Invalid simulation result");
  const logs = captureRpcArray(call.logs, undefined, MAX_SIMULATION_LOGS);
  return Object.freeze({
    blockNumber,
    blockHash: hash,
    parentHash,
    gasUsed,
    callCount: 1 as const,
    succeeded: true as const,
    balanceChanges: previewAccount
      ? simulatedBalanceChanges(logs, previewAccount)
      : undefined,
  });
}
