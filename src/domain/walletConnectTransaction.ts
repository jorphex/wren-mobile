import { getAddress, ZeroAddress } from "ethers";
import { MAX_CONTRACT_CALL_DATA_BYTES } from "./contractCallLimits";
import { MAX_CONTRACT_CALL_GAS_LIMIT } from "./contractCallPreflight";

const QUANTITY = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const DATA = /^0x(?:[0-9a-f]{2})*$/i;

export const WALLETCONNECT_TRANSACTION_QUANTITIES: ReadonlySet<string> =
  new Set([
    "value",
    "gas",
    "gasLimit",
    "chainId",
    "nonce",
    "type",
    "maxFeePerGas",
    "maxPriorityFeePerGas",
  ]);
export const WALLETCONNECT_TRANSACTION_FIELDS: ReadonlySet<string> = new Set([
  "from",
  "to",
  "data",
  "input",
  "accessList",
  ...WALLETCONNECT_TRANSACTION_QUANTITIES,
]);

export type WalletConnectTransaction = Readonly<{
  to: string | null;
  value: bigint;
  data: `0x${string}`;
  nonce?: bigint;
  requestedGasLimit?: bigint;
  fees?: Readonly<{ maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }>;
}>;

function quantity(value: unknown): bigint | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
    return BigInt(value);
  }
  if (typeof value === "string" && value.length <= 66 && QUANTITY.test(value)) {
    return BigInt(value);
  }
  return undefined;
}

function calldata(value: unknown): `0x${string}` | undefined {
  if (
    typeof value === "string" &&
    value.length <= MAX_CONTRACT_CALL_DATA_BYTES * 2 + 2 &&
    DATA.test(value)
  ) {
    return value.toLowerCase() as `0x${string}`;
  }
  return undefined;
}

/** Normalize the frozen request captured by the transport after session admission. */
export function parseWalletConnectTransaction(
  params: unknown,
  account: string,
  chainId: string,
): WalletConnectTransaction | undefined {
  if (!Array.isArray(params) || params.length !== 1) return;
  const record = params[0] as Readonly<Record<string, unknown>>;
  let to: string | null = null;
  try {
    if (record.to !== undefined && record.to !== null) {
      if (typeof record.to !== "string") return;
      to = getAddress(record.to);
    }
    if (
      to === ZeroAddress ||
      (record.from !== undefined &&
        (typeof record.from !== "string" ||
          getAddress(record.from).toLowerCase() !== account.toLowerCase()))
    ) {
      return;
    }
  } catch {
    return;
  }
  if (
    (record.chainId !== undefined &&
      quantity(record.chainId) !== BigInt(chainId.slice("eip155:".length))) ||
    (record.type !== undefined && quantity(record.type) !== 2n)
  ) {
    return;
  }
  const value = record.value === undefined ? 0n : quantity(record.value);
  if (value === undefined) return;
  const data = calldata(record.data ?? record.input ?? "0x");
  if (
    data === undefined ||
    (to === null && data === "0x") ||
    (record.input !== undefined && calldata(record.input) !== data)
  ) {
    return;
  }
  const nonce = quantity(record.nonce);
  if (
    record.nonce !== undefined &&
    (nonce === undefined || nonce > BigInt(Number.MAX_SAFE_INTEGER))
  ) {
    return;
  }
  const requestedGasLimit = quantity(record.gas ?? record.gasLimit);
  if (
    (record.gas !== undefined || record.gasLimit !== undefined) &&
    (data === "0x" ||
      requestedGasLimit === undefined ||
      requestedGasLimit === 0n ||
      requestedGasLimit > MAX_CONTRACT_CALL_GAS_LIMIT ||
      (record.gasLimit !== undefined &&
        quantity(record.gasLimit) !== requestedGasLimit))
  ) {
    return;
  }
  let fees: WalletConnectTransaction["fees"];
  if (
    record.maxFeePerGas !== undefined ||
    record.maxPriorityFeePerGas !== undefined
  ) {
    const maxFeePerGas = quantity(record.maxFeePerGas);
    const maxPriorityFeePerGas = quantity(record.maxPriorityFeePerGas);
    if (
      maxFeePerGas === undefined ||
      maxPriorityFeePerGas === undefined ||
      maxFeePerGas === 0n ||
      maxPriorityFeePerGas > maxFeePerGas
    ) {
      return;
    }
    fees = Object.freeze({ maxFeePerGas, maxPriorityFeePerGas });
  }
  return Object.freeze({
    to,
    value,
    data,
    ...(nonce === undefined ? {} : { nonce }),
    ...(requestedGasLimit === undefined ? {} : { requestedGasLimit }),
    ...(fees === undefined ? {} : { fees }),
  });
}
