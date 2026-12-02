import { Interface, TypedDataEncoder, getAddress } from "ethers";

/**
 * This parser is intentionally separate from transactionInspector.ts. That
 * module projects a durable, already-authorized transaction operation; this
 * module accepts only bounded, pasted read-only material and cannot become an
 * execution or persistence boundary.
 */
export const READ_ONLY_INSPECTOR_MAX_INPUT_BYTES = 64 * 1024;
export const READ_ONLY_INSPECTOR_MAX_CALLDATA_BYTES = 32 * 1024;
export const READ_ONLY_INSPECTOR_MAX_JSON_DEPTH = 16;
export const READ_ONLY_INSPECTOR_MAX_JSON_NODES = 2_048;
export const READ_ONLY_INSPECTOR_MAX_ACCESS_LIST_ADDRESSES = 64;
export const READ_ONLY_INSPECTOR_MAX_ACCESS_LIST_STORAGE_KEYS = 1_024;

const ADDRESS = /^0x[0-9a-fA-F]{40}$/u;
const DATA = /^0x(?:[0-9a-fA-F]{2})*$/u;
const QUANTITY = /^0x(?:0|[1-9a-fA-F][0-9a-fA-F]*)$/u;
const DECIMAL_CHAIN_ID = /^[1-9][0-9]*$/u;
const TYPE_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/u;
const FIELD_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/u;
const ARRAY_TYPE = /\[(?:|[1-9][0-9]{0,5})\]/gu;
const INTEGER_TYPE =
  /^(?:u?int)(?:8|16|24|32|40|48|56|64|72|80|88|96|104|112|120|128|136|144|152|160|168|176|184|192|200|208|216|224|232|240|248|256)$/u;
const FIXED_BYTES_TYPE = /^bytes(?:[1-9]|[12][0-9]|3[0-2])$/u;
const MAX_UINT256 = (1n << 256n) - 1n;
const MAX_SAFE_CHAIN_ID = BigInt(Number.MAX_SAFE_INTEGER);

const standardInterface = new Interface([
  "function transfer(address to,uint256 amount)",
  "function transferFrom(address from,address to,uint256 amount)",
  "function approve(address spender,uint256 amount)",
  "function allowance(address owner,address spender) view returns (uint256)",
  "function balanceOf(address account) view returns (uint256)",
  "function setApprovalForAll(address operator,bool approved)",
  "function safeTransferFrom(address from,address to,uint256 tokenId)",
  "function safeTransferFrom(address from,address to,uint256 tokenId,bytes data)",
  "function safeTransferFrom(address from,address to,uint256 id,uint256 amount,bytes data)",
  "function safeBatchTransferFrom(address from,address to,uint256[] ids,uint256[] amounts,bytes data)",
  "function permit(address owner,address spender,uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s)",
]);

export type ReadOnlyInspectorInputKind =
  "transaction" | "calldata" | "typed-data" | "json-rpc";
export type ReadOnlyInspectorSource = "direct" | "json-rpc";
export type ReadOnlyInspectorRpcMethod =
  | "eth_sendTransaction"
  | "eth_call"
  | "eth_estimateGas"
  | "eth_signTypedData_v3"
  | "eth_signTypedData_v4";
export type ReadOnlyInspectorTransactionType = "0x0" | "0x1" | "0x2";
export type ReadOnlyInspectorChainId = `eip155:${string}`;
export type ReadOnlyInspectorBlock =
  "latest" | "pending" | "safe" | "finalized" | "earliest" | `0x${string}`;

export interface ReadOnlyInspectorTransaction {
  readonly type: ReadOnlyInspectorTransactionType;
  readonly chainId?: ReadOnlyInspectorChainId;
  readonly nonce?: `0x${string}`;
  readonly from?: string;
  readonly to: string | null;
  readonly data: `0x${string}`;
  readonly value: `0x${string}`;
  readonly gasLimit?: `0x${string}`;
  readonly gasPrice?: `0x${string}`;
  readonly maxFeePerGas?: `0x${string}`;
  readonly maxPriorityFeePerGas?: `0x${string}`;
  readonly accessList?: Readonly<{
    readonly addresses: number;
    readonly storageKeys: number;
  }>;
}

export interface ReadOnlyInspectorCalldataContext {
  readonly chainId?: ReadOnlyInspectorChainId;
  readonly from?: string;
  readonly to?: string;
  readonly data: `0x${string}`;
  readonly value: `0x${string}`;
}

export interface ReadOnlyInspectorCalldataDecode {
  readonly status: "decoded" | "unknown" | "unavailable";
  readonly source: "bundled-standard-abi";
  readonly selector?: `0x${string}`;
  readonly method?: string;
  readonly signature?: string;
  readonly arguments?: readonly Readonly<{
    readonly name: string;
    readonly type: string;
    readonly value: string;
  }>[];
  readonly truncated?: true;
  readonly reason?: string;
}

export type ReadOnlyInspectorTypedDataRisk =
  "domain-chain-missing" | "domain-chain-invalid" | "domain-chain-mismatch";

export interface ReadOnlyInspectorTypedData {
  readonly version: "V3" | "V4";
  readonly primaryType: string;
  readonly signer?: string;
  readonly requestedChainId?: ReadOnlyInspectorChainId;
  readonly domain: Readonly<{
    readonly name?: string;
    readonly version?: string;
    readonly chainId?: ReadOnlyInspectorChainId;
    readonly verifyingContract?: string;
  }>;
  /** Canonical bounded JSON. It is display evidence only, never signing input. */
  readonly canonicalJson: string;
  readonly risks: readonly ReadOnlyInspectorTypedDataRisk[];
}

export interface ReadOnlyInspectorRpcEvidenceRequest {
  readonly purpose: "read-only-inspection";
  readonly chainId: ReadOnlyInspectorChainId;
  readonly from: string;
  readonly to: string | null;
  readonly value: `0x${string}`;
  readonly data: `0x${string}`;
  readonly type: ReadOnlyInspectorTransactionType;
  readonly gas?: `0x${string}`;
}

export type ReadOnlyInspection =
  | Readonly<{
      readonly kind: "transaction" | "calldata";
      readonly source: ReadOnlyInspectorSource;
      readonly sourceMethod?: ReadOnlyInspectorRpcMethod;
      /** A pasted non-latest block is disclosed but never treated as current RPC evidence. */
      readonly requestedBlock?: ReadOnlyInspectorBlock;
      readonly transaction: ReadOnlyInspectorTransaction;
      readonly decode: ReadOnlyInspectorCalldataDecode;
      readonly missingContext: readonly ("chainId" | "from" | "to")[];
      readonly rpcEvidenceRequest: ReadOnlyInspectorRpcEvidenceRequest | null;
    }>
  | Readonly<{
      readonly kind: "typed-data";
      readonly source: ReadOnlyInspectorSource;
      readonly sourceMethod?: ReadOnlyInspectorRpcMethod;
      readonly typedData: ReadOnlyInspectorTypedData;
      readonly missingContext: readonly ("chainId" | "signer")[];
      readonly rpcEvidenceRequest: null;
    }>;

export class ReadOnlyInspectorError extends Error {
  constructor(readonly code: "invalid-input") {
    super(`Read-only inspector failed: ${code}`);
    this.name = "ReadOnlyInspectorError";
  }
}

type JsonRecord = Record<string, unknown>;

function fail(): never {
  throw new ReadOnlyInspectorError("invalid-input");
}

function textByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function boundedText(value: unknown): string {
  if (
    typeof value !== "string" ||
    textByteLength(value) > READ_ONLY_INSPECTOR_MAX_INPUT_BYTES
  ) {
    fail();
  }
  return value;
}

function record(candidate: unknown): JsonRecord {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
    fail();
  const prototype = Object.getPrototypeOf(candidate);
  if (prototype !== Object.prototype && prototype !== null) fail();
  return candidate as JsonRecord;
}

function exactRecord(candidate: unknown, keys: readonly string[]): JsonRecord {
  try {
    const source = record(candidate);
    const ownKeys = Reflect.ownKeys(source);
    if (
      ownKeys.some((key) => typeof key !== "string" || !keys.includes(key)) ||
      ownKeys.length === 0
    ) {
      fail();
    }
    const output = Object.create(null) as JsonRecord;
    for (const key of ownKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(source, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) fail();
      output[key as string] = descriptor.value;
    }
    return output;
  } catch (error) {
    if (error instanceof ReadOnlyInspectorError) throw error;
    fail();
  }
}

function parseJson(text: string): unknown {
  const input = boundedText(text);
  let parsed: unknown;
  try {
    parsed = JSON.parse(input);
  } catch {
    fail();
  }
  assertBoundedJson(parsed);
  return parsed;
}

function assertBoundedJson(candidate: unknown): void {
  let nodes = 0;
  const visit = (value: unknown, depth: number): void => {
    nodes += 1;
    if (
      nodes > READ_ONLY_INSPECTOR_MAX_JSON_NODES ||
      depth > READ_ONLY_INSPECTOR_MAX_JSON_DEPTH
    ) {
      fail();
    }
    if (value === null || typeof value === "boolean") return;
    if (typeof value === "string") {
      if (textByteLength(value) > READ_ONLY_INSPECTOR_MAX_INPUT_BYTES) fail();
      return;
    }
    if (typeof value === "number") {
      if (!Number.isSafeInteger(value)) fail();
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, depth + 1));
      return;
    }
    const item = record(value);
    for (const [key, nested] of Object.entries(item)) {
      if (textByteLength(key) > 128) fail();
      visit(nested, depth + 1);
    }
  };
  visit(candidate, 0);
}

function canonicalAddress(value: unknown): string {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail();
  try {
    return getAddress(value).toLowerCase();
  } catch {
    fail();
  }
}

function canonicalData(value: unknown, required = false): `0x${string}` {
  if (value === undefined && !required) return "0x";
  if (
    typeof value !== "string" ||
    !DATA.test(value) ||
    textByteLength(value) > READ_ONLY_INSPECTOR_MAX_CALLDATA_BYTES * 2 + 2
  ) {
    fail();
  }
  return value.toLowerCase() as `0x${string}`;
}

function canonicalQuantity(value: unknown): `0x${string}` | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !QUANTITY.test(value)) fail();
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    fail();
  }
  if (parsed > MAX_UINT256) fail();
  return `0x${parsed.toString(16)}` as `0x${string}`;
}

function canonicalChainId(
  value: unknown,
): ReadOnlyInspectorChainId | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    (!DECIMAL_CHAIN_ID.test(value) && !QUANTITY.test(value))
  ) {
    fail();
  }
  let parsed: bigint;
  try {
    parsed = BigInt(value);
  } catch {
    fail();
  }
  if (parsed <= 0n || parsed > MAX_SAFE_CHAIN_ID) fail();
  return `eip155:${parsed.toString(10)}`;
}

function canonicalEmbeddedChainId(
  value: unknown,
): ReadOnlyInspectorChainId | undefined {
  const quantity = canonicalQuantity(value);
  if (!quantity) return undefined;
  return canonicalChainId(quantity);
}

function mergeChainId(
  embedded: ReadOnlyInspectorChainId | undefined,
  supplied: ReadOnlyInspectorChainId | undefined,
): ReadOnlyInspectorChainId | undefined {
  if (embedded && supplied && embedded !== supplied) fail();
  return embedded ?? supplied;
}

function accessListSummary(
  value: unknown,
):
  | Readonly<{ readonly addresses: number; readonly storageKeys: number }>
  | undefined {
  if (value === undefined) return undefined;
  if (
    !Array.isArray(value) ||
    value.length > READ_ONLY_INSPECTOR_MAX_ACCESS_LIST_ADDRESSES
  )
    fail();
  let storageKeys = 0;
  for (const entry of value) {
    const parsed = exactRecord(entry, ["address", "storageKeys"]);
    if (Object.keys(parsed).length !== 2 || !Array.isArray(parsed.storageKeys))
      fail();
    canonicalAddress(parsed.address);
    if (
      parsed.storageKeys.length + storageKeys >
      READ_ONLY_INSPECTOR_MAX_ACCESS_LIST_STORAGE_KEYS
    ) {
      fail();
    }
    for (const key of parsed.storageKeys) {
      if (typeof key !== "string" || !/^0x[0-9a-fA-F]{64}$/u.test(key)) fail();
    }
    storageKeys += parsed.storageKeys.length;
  }
  return Object.freeze({ addresses: value.length, storageKeys });
}

function transactionFrom(
  candidate: unknown,
  suppliedChainId?: ReadOnlyInspectorChainId,
): ReadOnlyInspectorTransaction {
  const input = exactRecord(candidate, [
    "nonce",
    "gasPrice",
    "gas",
    "gasLimit",
    "maxPriorityFeePerGas",
    "maxFeePerGas",
    "from",
    "to",
    "data",
    "value",
    "chainId",
    "type",
    "accessList",
  ]);
  if (input.gas !== undefined && input.gasLimit !== undefined) fail();
  const gasPrice = canonicalQuantity(input.gasPrice);
  const maxFeePerGas = canonicalQuantity(input.maxFeePerGas);
  const maxPriorityFeePerGas = canonicalQuantity(input.maxPriorityFeePerGas);
  if (gasPrice && (maxFeePerGas || maxPriorityFeePerGas)) fail();
  if (
    maxFeePerGas &&
    maxPriorityFeePerGas &&
    BigInt(maxPriorityFeePerGas) > BigInt(maxFeePerGas)
  ) {
    fail();
  }
  const accessList = accessListSummary(input.accessList);
  const typeValue = canonicalQuantity(input.type);
  if (
    typeValue &&
    typeValue !== "0x0" &&
    typeValue !== "0x1" &&
    typeValue !== "0x2"
  )
    fail();
  const type = (typeValue ??
    (maxFeePerGas || maxPriorityFeePerGas
      ? "0x2"
      : accessList
        ? "0x1"
        : "0x0")) as ReadOnlyInspectorTransactionType;
  if (
    (type === "0x0" && accessList) ||
    (type === "0x1" && (maxFeePerGas || maxPriorityFeePerGas)) ||
    (type === "0x2" && gasPrice)
  ) {
    fail();
  }
  const to =
    input.to === undefined || input.to === null
      ? null
      : canonicalAddress(input.to);
  const chainId = mergeChainId(
    canonicalEmbeddedChainId(input.chainId),
    suppliedChainId,
  );
  const output: ReadOnlyInspectorTransaction = {
    type,
    to,
    data: canonicalData(input.data),
    value: canonicalQuantity(input.value) ?? "0x0",
    ...(chainId ? { chainId } : {}),
    ...(input.nonce === undefined
      ? {}
      : { nonce: canonicalQuantity(input.nonce) as `0x${string}` }),
    ...(input.from === undefined ? {} : { from: canonicalAddress(input.from) }),
    ...(input.gas === undefined && input.gasLimit === undefined
      ? {}
      : {
          gasLimit: canonicalQuantity(
            input.gas ?? input.gasLimit,
          ) as `0x${string}`,
        }),
    ...(gasPrice ? { gasPrice } : {}),
    ...(maxFeePerGas ? { maxFeePerGas } : {}),
    ...(maxPriorityFeePerGas ? { maxPriorityFeePerGas } : {}),
    ...(accessList ? { accessList } : {}),
  };
  return Object.freeze(output);
}

function calldataContextFrom(
  candidate: unknown,
): ReadOnlyInspectorCalldataContext {
  const input = exactRecord(candidate, [
    "kind",
    "data",
    "chainId",
    "from",
    "to",
    "value",
  ]);
  if (input.kind !== "calldata") fail();
  const chainId = canonicalChainId(input.chainId);
  const output: ReadOnlyInspectorCalldataContext = {
    data: canonicalData(input.data, true),
    value: canonicalQuantity(input.value) ?? "0x0",
    ...(chainId ? { chainId } : {}),
    ...(input.from === undefined ? {} : { from: canonicalAddress(input.from) }),
    ...(input.to === undefined ? {} : { to: canonicalAddress(input.to) }),
  };
  return Object.freeze(output);
}

function boundedDisplay(value: string): {
  readonly value: string;
  readonly truncated: boolean;
} {
  return value.length > 512
    ? Object.freeze({ value: `${value.slice(0, 511)}…`, truncated: true })
    : Object.freeze({ value, truncated: false });
}

function displayArgument(value: unknown): {
  readonly value: string;
  readonly truncated: boolean;
} {
  if (Array.isArray(value)) {
    const shown = value.slice(0, 32).map((item) => displayArgument(item));
    const text = boundedDisplay(
      `[${shown.map((item) => item.value).join(", ")}${value.length > shown.length ? ", …" : ""}]`,
    );
    return Object.freeze({
      value: text.value,
      truncated:
        text.truncated ||
        value.length > shown.length ||
        shown.some((item) => item.truncated),
    });
  }
  if (typeof value === "bigint")
    return Object.freeze({ value: value.toString(10), truncated: false });
  return boundedDisplay(String(value));
}

export function decodeReadOnlyCalldata(
  data: `0x${string}`,
): ReadOnlyInspectorCalldataDecode {
  if (data === "0x") {
    return Object.freeze({
      status: "unavailable",
      source: "bundled-standard-abi",
      reason: "No function selector is present; a fallback may still execute",
    });
  }
  const selector = data.slice(0, 10).toLowerCase() as `0x${string}`;
  if (data.length < 10) {
    return Object.freeze({
      status: "unavailable",
      source: "bundled-standard-abi",
      selector,
      reason: "Calldata is shorter than a function selector",
    });
  }
  try {
    const parsed = standardInterface.parseTransaction({ data });
    if (!parsed) throw new Error("unknown selector");
    let truncated = false;
    const argumentsList = parsed.fragment.inputs
      .slice(0, 16)
      .map((input, index) => {
        const displayed = displayArgument(parsed.args[index]);
        truncated ||= displayed.truncated;
        return Object.freeze({
          name: input.name || `arg${index}`,
          type: input.type,
          value: displayed.value,
        });
      });
    return Object.freeze({
      status: "decoded",
      source: "bundled-standard-abi",
      selector,
      method: parsed.name,
      signature: parsed.signature,
      arguments: Object.freeze(argumentsList),
      ...(truncated || parsed.fragment.inputs.length > argumentsList.length
        ? { truncated: true as const }
        : {}),
    });
  } catch {
    return Object.freeze({
      status: "unknown",
      source: "bundled-standard-abi",
      selector,
      reason:
        "Selector or arguments are not in Wren's bundled standard ABI set",
    });
  }
}

function baseType(type: string): string {
  return type.replace(ARRAY_TYPE, "");
}

function validFieldType(
  type: unknown,
  customTypes: ReadonlySet<string>,
): boolean {
  if (typeof type !== "string") return false;
  const base = baseType(type);
  const suffix = type.slice(base.length);
  const suffixes = suffix.match(ARRAY_TYPE) ?? [];
  return (
    suffixes.join("") === suffix &&
    suffixes.length <= 4 &&
    (base === "address" ||
      base === "bool" ||
      base === "string" ||
      base === "bytes" ||
      FIXED_BYTES_TYPE.test(base) ||
      INTEGER_TYPE.test(base) ||
      customTypes.has(base))
  );
}

function canonicalJson(candidate: unknown): string {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(record(value))
          .sort(([left], [right]) => left.localeCompare(right))
          .map(([key, nested]) => [key, normalize(nested)]),
      );
    }
    return value;
  };
  const text = JSON.stringify(normalize(candidate));
  if (textByteLength(text) > READ_ONLY_INSPECTOR_MAX_INPUT_BYTES) fail();
  return text;
}

function typedDomainSummary(domain: JsonRecord): {
  readonly summary: ReadOnlyInspectorTypedData["domain"];
  readonly domainChainId: ReadOnlyInspectorChainId | undefined;
  readonly domainChainInvalid: boolean;
} {
  let domainChainId: ReadOnlyInspectorChainId | undefined;
  let domainChainInvalid = false;
  if (domain.chainId !== undefined) {
    try {
      domainChainId =
        typeof domain.chainId === "number" &&
        Number.isSafeInteger(domain.chainId)
          ? canonicalChainId(String(domain.chainId))
          : canonicalChainId(domain.chainId);
    } catch {
      domainChainInvalid = true;
    }
  }
  let verifyingContract: string | undefined;
  if (domain.verifyingContract !== undefined) {
    try {
      verifyingContract = canonicalAddress(domain.verifyingContract);
    } catch {
      // It remains visible only through bounded canonical JSON; no address fact is invented.
    }
  }
  const summary = Object.freeze({
    ...(typeof domain.name === "string" && textByteLength(domain.name) <= 128
      ? { name: domain.name }
      : {}),
    ...(typeof domain.version === "string" &&
    textByteLength(domain.version) <= 64
      ? { version: domain.version }
      : {}),
    ...(domainChainId ? { chainId: domainChainId } : {}),
    ...(verifyingContract ? { verifyingContract } : {}),
  });
  return Object.freeze({ summary, domainChainId, domainChainInvalid });
}

function typedDataFrom(
  candidate: unknown,
  version: "V3" | "V4",
  suppliedChainId?: ReadOnlyInspectorChainId,
  signer?: string,
): ReadOnlyInspectorTypedData {
  const input = exactRecord(candidate, [
    "types",
    "primaryType",
    "domain",
    "message",
  ]);
  if (
    Object.keys(input).length !== 4 ||
    typeof input.primaryType !== "string" ||
    !TYPE_NAME.test(input.primaryType)
  ) {
    fail();
  }
  const types = record(input.types);
  const domain = record(input.domain);
  record(input.message);
  const typeNames = Object.keys(types);
  if (
    typeNames.length === 0 ||
    typeNames.length > 32 ||
    !typeNames.includes("EIP712Domain") ||
    input.primaryType === "EIP712Domain" ||
    !typeNames.includes(input.primaryType)
  )
    fail();
  const customTypes = new Set(typeNames);
  for (const name of typeNames) {
    if (
      !TYPE_NAME.test(name) ||
      !Array.isArray(types[name]) ||
      (types[name] as unknown[]).length > 32
    ) {
      fail();
    }
    const fields = types[name] as unknown[];
    const names = new Set<string>();
    for (const field of fields) {
      const entry = exactRecord(field, ["name", "type"]);
      if (
        Object.keys(entry).length !== 2 ||
        typeof entry.name !== "string" ||
        !FIELD_NAME.test(entry.name) ||
        names.has(entry.name) ||
        !validFieldType(entry.type, customTypes) ||
        (version === "V3" &&
          typeof entry.type === "string" &&
          entry.type.includes("["))
      ) {
        fail();
      }
      names.add(entry.name);
    }
  }
  const encoderTypes: Record<string, { name: string; type: string }[]> =
    Object.create(null) as Record<string, { name: string; type: string }[]>;
  for (const name of typeNames) {
    if (name === "EIP712Domain") continue;
    const fields = types[name] as unknown[];
    encoderTypes[name] = fields.map((field) => {
      const entry = exactRecord(field, ["name", "type"]);
      if (typeof entry.name !== "string" || typeof entry.type !== "string")
        fail();
      return { name: entry.name, type: entry.type };
    });
  }
  try {
    TypedDataEncoder.from(encoderTypes);
  } catch {
    fail();
  }
  const domainSummary = typedDomainSummary(domain);
  const risks: ReadOnlyInspectorTypedDataRisk[] = [];
  if (domain.chainId === undefined) risks.push("domain-chain-missing");
  else if (domainSummary.domainChainInvalid) risks.push("domain-chain-invalid");
  else if (suppliedChainId && domainSummary.domainChainId !== suppliedChainId) {
    risks.push("domain-chain-mismatch");
  }
  return Object.freeze({
    version,
    primaryType: input.primaryType,
    ...(signer ? { signer } : {}),
    ...(suppliedChainId ? { requestedChainId: suppliedChainId } : {}),
    domain: domainSummary.summary,
    canonicalJson: canonicalJson(input),
    risks: Object.freeze(risks),
  });
}

function method(value: unknown): ReadOnlyInspectorRpcMethod {
  if (
    value !== "eth_sendTransaction" &&
    value !== "eth_call" &&
    value !== "eth_estimateGas" &&
    value !== "eth_signTypedData_v3" &&
    value !== "eth_signTypedData_v4"
  ) {
    fail();
  }
  return value;
}

function rpcId(value: unknown): void {
  if (!(
    (typeof value === "string" &&
      value.length > 0 &&
      textByteLength(value) <= 128) ||
    (typeof value === "number" && Number.isSafeInteger(value))
  )) {
    fail();
  }
}

function rpcBlock(value: unknown): ReadOnlyInspectorBlock | undefined {
  if (value === undefined) return undefined;
  if (
    value === "latest" ||
    value === "pending" ||
    value === "safe" ||
    value === "finalized" ||
    value === "earliest"
  ) {
    return value;
  }
  return canonicalQuantity(value);
}

function transactionInspection(
  kind: "transaction" | "calldata",
  source: ReadOnlyInspectorSource,
  transaction: ReadOnlyInspectorTransaction,
  sourceMethod?: ReadOnlyInspectorRpcMethod,
  requestedBlock?: ReadOnlyInspectorBlock,
): ReadOnlyInspection {
  const missingContext: ("chainId" | "from" | "to")[] = [];
  if (!transaction.chainId) missingContext.push("chainId");
  if (!transaction.from) missingContext.push("from");
  if (kind === "calldata" && !transaction.to) missingContext.push("to");
  const rpcEvidenceRequest =
    transaction.chainId &&
    transaction.from &&
    (kind === "transaction" || transaction.to) &&
    (requestedBlock === undefined || requestedBlock === "latest")
      ? Object.freeze({
          purpose: "read-only-inspection" as const,
          chainId: transaction.chainId,
          from: transaction.from,
          to: transaction.to,
          value: transaction.value,
          data: transaction.data,
          type: transaction.type,
          ...(transaction.gasLimit && { gas: transaction.gasLimit }),
        })
      : null;
  return Object.freeze({
    kind,
    source,
    ...(sourceMethod ? { sourceMethod } : {}),
    ...(requestedBlock ? { requestedBlock } : {}),
    transaction,
    decode:
      kind === "transaction" && transaction.to === null
        ? Object.freeze({
            status: "unavailable" as const,
            source: "bundled-standard-abi" as const,
            reason:
              "Contract-creation initcode is not decoded as function calldata",
          })
        : decodeReadOnlyCalldata(transaction.data),
    missingContext: Object.freeze(missingContext),
    rpcEvidenceRequest,
  });
}

function typedDataInspection(
  source: ReadOnlyInspectorSource,
  typedData: ReadOnlyInspectorTypedData,
  sourceMethod?: ReadOnlyInspectorRpcMethod,
): ReadOnlyInspection {
  return Object.freeze({
    kind: "typed-data" as const,
    source,
    ...(sourceMethod ? { sourceMethod } : {}),
    typedData,
    missingContext: Object.freeze([
      ...(typedData.requestedChainId ? [] : (["chainId"] as const)),
      ...(typedData.signer ? [] : (["signer"] as const)),
    ]),
    rpcEvidenceRequest: null,
  });
}

function jsonRpcInspection(
  candidate: unknown,
  suppliedChainId?: ReadOnlyInspectorChainId,
): ReadOnlyInspection {
  const input = exactRecord(candidate, ["jsonrpc", "id", "method", "params"]);
  if (
    Object.keys(input).length !== 4 ||
    input.jsonrpc !== "2.0" ||
    !Array.isArray(input.params)
  )
    fail();
  rpcId(input.id);
  const rpcMethod = method(input.method);
  const params = input.params;
  if (rpcMethod === "eth_sendTransaction") {
    if (params.length !== 1) fail();
    return transactionInspection(
      "transaction",
      "json-rpc",
      transactionFrom(params[0], suppliedChainId),
      rpcMethod,
    );
  }
  if (rpcMethod === "eth_call" || rpcMethod === "eth_estimateGas") {
    if (params.length < 1 || params.length > 2) fail();
    const requestedBlock = rpcBlock(params[1]);
    return transactionInspection(
      "transaction",
      "json-rpc",
      transactionFrom(params[0], suppliedChainId),
      rpcMethod,
      requestedBlock,
    );
  }
  if (params.length !== 2) fail();
  const firstIsAddress =
    typeof params[0] === "string" && ADDRESS.test(params[0]);
  const secondIsAddress =
    typeof params[1] === "string" && ADDRESS.test(params[1]);
  if (firstIsAddress === secondIsAddress) fail();
  const signer = canonicalAddress(firstIsAddress ? params[0] : params[1]);
  const rawTypedData = firstIsAddress ? params[1] : params[0];
  const typedData = typedDataFrom(
    typeof rawTypedData === "string" ? parseJson(rawTypedData) : rawTypedData,
    rpcMethod === "eth_signTypedData_v3" ? "V3" : "V4",
    suppliedChainId,
    signer,
  );
  return typedDataInspection("json-rpc", typedData, rpcMethod);
}

/**
 * Parses and locally projects a strictly bounded read-only subject. It neither
 * talks to a network nor accepts a signed/raw transaction, request queue, or
 * persistence handle.
 */
export function inspectReadOnlyInput(candidate: unknown): ReadOnlyInspection {
  try {
    const input = exactRecord(candidate, [
      "kind",
      "input",
      "data",
      "chainId",
      "from",
      "to",
      "value",
      "version",
    ]);
    if (typeof input.kind !== "string") fail();
    if (input.kind === "transaction") {
      if (Object.keys(input).length !== 2) fail();
      return transactionInspection(
        "transaction",
        "direct",
        transactionFrom(parseJson(boundedText(input.input))),
      );
    }
    if (input.kind === "calldata") {
      const context = calldataContextFrom(input);
      return transactionInspection(
        "calldata",
        "direct",
        Object.freeze({
          type: "0x0" as const,
          to: context.to ?? null,
          data: context.data,
          value: context.value,
          ...(context.chainId ? { chainId: context.chainId } : {}),
          ...(context.from ? { from: context.from } : {}),
        }),
      );
    }
    if (input.kind === "typed-data") {
      if (
        Object.keys(input).some(
          (key) => !["kind", "input", "chainId", "version"].includes(key),
        ) ||
        typeof input.input !== "string" ||
        (input.version !== undefined &&
          input.version !== "V3" &&
          input.version !== "V4")
      ) {
        fail();
      }
      return typedDataInspection(
        "direct",
        typedDataFrom(
          parseJson(boundedText(input.input)),
          (input.version ?? "V4") as "V3" | "V4",
          canonicalChainId(input.chainId),
        ),
      );
    }
    if (input.kind === "json-rpc") {
      if (
        Object.keys(input).some(
          (key) => !["kind", "input", "chainId"].includes(key),
        ) ||
        typeof input.input !== "string"
      ) {
        fail();
      }
      return jsonRpcInspection(
        parseJson(boundedText(input.input)),
        canonicalChainId(input.chainId),
      );
    }
    fail();
  } catch (error) {
    if (error instanceof ReadOnlyInspectorError) throw error;
    fail();
  }
}
