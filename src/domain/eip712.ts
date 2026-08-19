import {
  concat,
  getAddress,
  keccak256,
  toUtf8Bytes,
  TypedDataEncoder,
} from "ethers";

/** Bounds an untrusted WalletConnect JSON payload before parsing or rendering it. */
export const MAX_EIP712_PAYLOAD_BYTES = 32 * 1024;
export const MAX_EIP712_JSON_DEPTH = 16;
export const MAX_EIP712_JSON_NODES = 2_048;
export const MAX_EIP712_STRING_BYTES = 8 * 1024;
export const MAX_EIP712_TYPES = 64;
export const MAX_EIP712_FIELDS_PER_TYPE = 64;
export const MAX_EIP712_TYPE_NAME_LENGTH = 64;
export const MAX_EIP712_ARRAY_LENGTH = 256;
export const MAX_EIP712_ARRAY_DIMENSIONS = 4;
export const MAX_EIP712_BYTES_LENGTH = 8 * 1024;
export const MAX_EIP712_TTL_SECONDS = 15 * 60;
export const MAX_EIP712_IDENTITY_LENGTH = 256;
export const MAX_EIP712_REQUESTER_LABEL_LENGTH = 80;
export const MAX_EIP712_REQUESTER_URL_LENGTH = 2_048;

const REQUEST_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const EIP155_CHAIN = /^eip155:([1-9][0-9]*)$/;
const EVM_ADDRESS = /^0x[0-9a-f]{40}$/i;
const HEX_BYTES = /^0x(?:[0-9a-f]{2})*$/i;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const DECIMAL_INTEGER = /^(?:0|-?[1-9][0-9]*)$/;
const UNSIGNED_DECIMAL_INTEGER = /^(?:0|[1-9][0-9]*)$/;
const MAX_EVM_CHAIN_ID = (1n << 256n) - 1n;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;
const AMBIGUOUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const DOMAIN_FIELDS = Object.freeze([
  Object.freeze({ name: "name", type: "string" }),
  Object.freeze({ name: "version", type: "string" }),
  Object.freeze({ name: "chainId", type: "uint256" }),
  Object.freeze({ name: "verifyingContract", type: "address" }),
  Object.freeze({ name: "salt", type: "bytes32" }),
] as const);

type JsonScalar = null | boolean | number | string;
type JsonValue = JsonScalar | JsonValue[] | JsonObject;
type JsonObject = { readonly [key: string]: JsonValue };

export interface Eip712Field {
  readonly name: string;
  readonly type: string;
}

export interface Eip712Requester {
  readonly label: string;
  readonly url?: string;
  readonly verified: false;
}

export interface Eip712SignedData {
  readonly types: Readonly<Record<string, readonly Eip712Field[]>>;
  readonly primaryType: string;
  readonly domain: Readonly<Record<string, unknown>>;
  readonly message: Readonly<Record<string, unknown>>;
}

export type Eip712Risk =
  | "unverified-requester"
  | "domain-chain-missing"
  | "domain-chain-mismatch"
  | "verifying-contract-missing"
  | "verifying-contract-zero"
  | "non-printing-characters";

export interface Eip712Review {
  readonly identity: string;
  readonly chainId: string;
  readonly address: string;
  readonly requester: Eip712Requester;
  readonly expiresAt: number;
  readonly version: "V4";
  /** Exact admitted UTF-8 JSON bytes; canonicalPayload is separate review evidence. */
  readonly typedDataHex: string;
  readonly byteLength: number;
  readonly signedData: Eip712SignedData;
  readonly canonicalPayload: string;
  readonly displayData: Eip712SignedData;
  readonly domainSeparator: string;
  readonly messageHash: string;
  readonly digest: string;
  readonly risks: readonly Eip712Risk[];
}

export interface Eip712ReviewInput {
  readonly identity: string;
  readonly chainId: string;
  readonly selectedAddress: string;
  /** Exactly [selected account address, the unparsed eth_signTypedData_v4 JSON]. */
  readonly params: unknown;
  readonly requester: unknown;
  /** Unix seconds. */
  readonly expiresAt: number;
}

export type Eip712ReviewFailureCode =
  | "invalid-identity"
  | "invalid-chain"
  | "invalid-address"
  | "invalid-expiry"
  | "invalid-params"
  | "payload-too-large"
  | "invalid-json"
  | "duplicate-json-key"
  | "json-too-deep"
  | "json-too-complex"
  | "invalid-typed-data"
  | "invalid-types"
  | "invalid-domain"
  | "invalid-message"
  | "invalid-requester";

export class Eip712ReviewError extends Error {
  constructor(readonly code: Eip712ReviewFailureCode) {
    super(code);
    this.name = "Eip712ReviewError";
  }
}

function fail(code: Eip712ReviewFailureCode): never {
  throw new Eip712ReviewError(code);
}

function isValidUnicode(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function byteLength(value: string) {
  if (!isValidUnicode(value)) fail("invalid-json");
  return toUtf8Bytes(value).length;
}

function utf8Hex(value: string) {
  let output = "0x";
  for (const byte of toUtf8Bytes(value)) {
    output += byte.toString(16).padStart(2, "0");
  }
  return output;
}

class StrictJsonParser {
  private position = 0;
  private nodes = 0;

  constructor(private readonly source: string) {}

  parse(): JsonValue {
    this.skipWhitespace();
    const value = this.parseValue(0);
    this.skipWhitespace();
    if (this.position !== this.source.length) fail("invalid-json");
    return value;
  }

  private parseValue(depth: number): JsonValue {
    if (depth > MAX_EIP712_JSON_DEPTH) fail("json-too-deep");
    this.nodes += 1;
    if (this.nodes > MAX_EIP712_JSON_NODES) fail("json-too-complex");

    const character = this.source[this.position];
    if (character === "{") return this.parseObject(depth);
    if (character === "[") return this.parseArray(depth);
    if (character === '"') return this.parseString();
    if (character === "t") return this.parseLiteral("true", true);
    if (character === "f") return this.parseLiteral("false", false);
    if (character === "n") return this.parseLiteral("null", null);
    if (
      character === "-" ||
      (character !== undefined && /[0-9]/.test(character))
    ) {
      return this.parseNumber();
    }
    fail("invalid-json");
  }

  private parseObject(depth: number): JsonObject {
    this.position += 1;
    const value: Record<string, JsonValue> = Object.create(null) as Record<
      string,
      JsonValue
    >;
    this.skipWhitespace();
    if (this.consume("}")) return value;

    while (true) {
      if (this.source[this.position] !== '"') fail("invalid-json");
      const key = this.parseString();
      if (AMBIGUOUS_KEYS.has(key)) fail("invalid-json");
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        fail("duplicate-json-key");
      }
      this.skipWhitespace();
      if (!this.consume(":")) fail("invalid-json");
      this.skipWhitespace();
      value[key] = this.parseValue(depth + 1);
      this.skipWhitespace();
      if (this.consume("}")) return value;
      if (!this.consume(",")) fail("invalid-json");
      this.skipWhitespace();
    }
  }

  private parseArray(depth: number): JsonValue[] {
    this.position += 1;
    const value: JsonValue[] = [];
    this.skipWhitespace();
    if (this.consume("]")) return value;

    while (true) {
      value.push(this.parseValue(depth + 1));
      this.skipWhitespace();
      if (this.consume("]")) return value;
      if (!this.consume(",")) fail("invalid-json");
      this.skipWhitespace();
    }
  }

  private parseString(): string {
    this.position += 1;
    let value = "";
    while (this.position < this.source.length) {
      const character = this.source[this.position];
      if (character === '"') {
        this.position += 1;
        if (!isValidUnicode(value)) fail("invalid-json");
        return value;
      }
      if (character === undefined || character.charCodeAt(0) <= 0x1f) {
        fail("invalid-json");
      }
      if (character !== "\\") {
        value += character;
        this.position += 1;
        continue;
      }

      this.position += 1;
      const escape = this.source[this.position];
      this.position += 1;
      if (escape === '"' || escape === "\\" || escape === "/") value += escape;
      else if (escape === "b") value += "\b";
      else if (escape === "f") value += "\f";
      else if (escape === "n") value += "\n";
      else if (escape === "r") value += "\r";
      else if (escape === "t") value += "\t";
      else if (escape === "u") {
        const digits = this.source.slice(this.position, this.position + 4);
        if (!/^[0-9a-fA-F]{4}$/.test(digits)) fail("invalid-json");
        value += String.fromCharCode(Number.parseInt(digits, 16));
        this.position += 4;
      } else fail("invalid-json");
    }
    fail("invalid-json");
  }

  private parseNumber(): number {
    const remaining = this.source.slice(this.position);
    // Typed data has no fractional atomic type. Reject exponent and fraction
    // spellings instead of silently collapsing distinct JSON lexemes.
    const match = /^(?:0|-?[1-9][0-9]*)/.exec(remaining);
    if (!match) fail("invalid-json");
    const token = match[0];
    this.position += token.length;
    const value = Number(token);
    if (!Number.isSafeInteger(value)) fail("invalid-json");
    return value;
  }

  private parseLiteral<T extends JsonScalar>(token: string, value: T): T {
    if (
      this.source.slice(this.position, this.position + token.length) !== token
    ) {
      fail("invalid-json");
    }
    this.position += token.length;
    return value;
  }

  private skipWhitespace() {
    while (
      /\s/.test(this.source[this.position] ?? "") &&
      this.position < this.source.length
    ) {
      const character = this.source[this.position];
      if (
        character !== " " &&
        character !== "\n" &&
        character !== "\r" &&
        character !== "\t"
      ) {
        fail("invalid-json");
      }
      this.position += 1;
    }
  }

  private consume(character: string) {
    if (this.source[this.position] !== character) return false;
    this.position += 1;
    return true;
  }
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(value: JsonObject, keys: readonly string[]) {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length && actual.every((key) => keys.includes(key))
  );
}

function canonicalChainId(value: string) {
  if (typeof value !== "string") fail("invalid-chain");
  const match = EIP155_CHAIN.exec(value);
  if (!match?.[1] || match[1].length > 78) fail("invalid-chain");
  try {
    if (BigInt(match[1]) > MAX_EVM_CHAIN_ID) fail("invalid-chain");
  } catch {
    fail("invalid-chain");
  }
  return value;
}

function canonicalAddress(
  value: unknown,
  code: "invalid-address" | "invalid-message" | "invalid-params",
) {
  if (typeof value !== "string" || !EVM_ADDRESS.test(value)) fail(code);
  try {
    return getAddress(value).toLowerCase();
  } catch {
    fail(code);
  }
}

function parseParams(params: unknown, selectedAddress: string) {
  if (!Array.isArray(params) || params.length !== 2) fail("invalid-params");
  const suppliedAddress = params[0];
  const payload = params[1];
  if (typeof suppliedAddress !== "string" || typeof payload !== "string") {
    fail("invalid-params");
  }
  const canonicalSuppliedAddress = canonicalAddress(
    suppliedAddress,
    "invalid-params",
  );
  if (canonicalSuppliedAddress !== selectedAddress) {
    fail("invalid-params");
  }
  if (payload.length > MAX_EIP712_PAYLOAD_BYTES) fail("payload-too-large");
  if (byteLength(payload) > MAX_EIP712_PAYLOAD_BYTES) fail("payload-too-large");
  return payload;
}

interface ParsedType {
  readonly source: string;
  readonly base: string;
  /** Dimensions are stored inner-to-outer, in source order. Null is dynamic. */
  readonly dimensions: readonly (number | null)[];
  readonly kind: "bool" | "address" | "string" | "bytes" | "integer" | "struct";
  readonly bits?: number;
  readonly signed?: boolean;
  readonly bytes?: number;
}

function parseType(
  source: string,
  declaredTypes: ReadonlySet<string>,
): ParsedType {
  if (
    typeof source !== "string" ||
    source.length > MAX_EIP712_TYPE_NAME_LENGTH * 2
  ) {
    fail("invalid-types");
  }
  const baseMatch = /^([A-Za-z_$][A-Za-z0-9_$]*)/.exec(source);
  if (!baseMatch?.[1]) fail("invalid-types");
  const base = baseMatch[1];
  const dimensions: (number | null)[] = [];
  let suffix = source.slice(base.length);
  while (suffix.length > 0) {
    const dimension = /^\[(|[1-9][0-9]*)\]/.exec(suffix);
    if (!dimension) fail("invalid-types");
    dimensions.push(dimension[1] === "" ? null : Number(dimension[1]));
    if (dimensions.length > MAX_EIP712_ARRAY_DIMENSIONS) fail("invalid-types");
    const size = dimension[1] === "" ? null : Number(dimension[1]);
    if (
      size !== null &&
      (!Number.isSafeInteger(size) || size > MAX_EIP712_ARRAY_LENGTH)
    ) {
      fail("invalid-types");
    }
    suffix = suffix.slice(dimension[0].length);
  }

  let atomic: Omit<ParsedType, "source" | "base" | "dimensions">;
  if (base === "bool") atomic = { kind: "bool" };
  else if (base === "address") atomic = { kind: "address" };
  else if (base === "string") atomic = { kind: "string" };
  else if (base === "bytes") atomic = { kind: "bytes" };
  else {
    const fixedBytes = /^bytes([0-9]+)$/.exec(base);
    const integer = /^(u?int)([0-9]+)$/.exec(base);
    if (fixedBytes?.[1]) {
      const size = Number(fixedBytes[1]);
      if (size < 1 || size > 32) fail("invalid-types");
      atomic = { kind: "bytes", bytes: size };
    } else if (integer?.[1] && integer[2]) {
      const bits = Number(integer[2]);
      if (bits < 8 || bits > 256 || bits % 8 !== 0) fail("invalid-types");
      atomic = { kind: "integer", bits, signed: integer[1] === "int" };
    } else if (base === "int" || base === "uint") {
      fail("invalid-types");
    } else if (declaredTypes.has(base) && base !== "EIP712Domain") {
      atomic = { kind: "struct" };
    } else {
      fail("invalid-types");
    }
  }
  return { source, base, dimensions, ...atomic };
}

interface ValidatedTypes {
  readonly all: Readonly<Record<string, readonly Eip712Field[]>>;
  readonly user: Readonly<Record<string, readonly Eip712Field[]>>;
  readonly parsed: ReadonlyMap<string, readonly ParsedType[]>;
}

function validateTypes(value: JsonValue, primaryType: string): ValidatedTypes {
  if (!isJsonObject(value)) fail("invalid-types");
  const names = Object.keys(value);
  if (
    names.length === 0 ||
    names.length > MAX_EIP712_TYPES ||
    !names.includes("EIP712Domain")
  ) {
    fail("invalid-types");
  }
  if (!IDENTIFIER.test(primaryType) || primaryType === "EIP712Domain")
    fail("invalid-types");
  if (!names.includes(primaryType)) fail("invalid-types");
  for (const name of names) {
    if (
      !IDENTIFIER.test(name) ||
      name.length > MAX_EIP712_TYPE_NAME_LENGTH ||
      AMBIGUOUS_KEYS.has(name) ||
      /^(?:bool|address|string|bytes|bytes[0-9]+|u?int[0-9]*|uint)$/.test(name)
    ) {
      fail("invalid-types");
    }
  }

  const declared = new Set(names);
  const all: Record<string, readonly Eip712Field[]> = Object.create(
    null,
  ) as Record<string, readonly Eip712Field[]>;
  const parsed = new Map<string, readonly ParsedType[]>();
  for (const name of names) {
    const fields = value[name];
    if (!Array.isArray(fields) || fields.length > MAX_EIP712_FIELDS_PER_TYPE) {
      fail("invalid-types");
    }
    const usedNames = new Set<string>();
    const normalizedFields: Eip712Field[] = [];
    const parsedFields: ParsedType[] = [];
    for (const field of fields) {
      if (!isJsonObject(field) || !exactKeys(field, ["name", "type"])) {
        fail("invalid-types");
      }
      const fieldName = field.name;
      const fieldType = field.type;
      if (
        typeof fieldName !== "string" ||
        !IDENTIFIER.test(fieldName) ||
        fieldName.length > MAX_EIP712_TYPE_NAME_LENGTH ||
        AMBIGUOUS_KEYS.has(fieldName) ||
        usedNames.has(fieldName) ||
        typeof fieldType !== "string"
      ) {
        fail("invalid-types");
      }
      usedNames.add(fieldName);
      const parsedType = parseType(fieldType, declared);
      normalizedFields.push(
        Object.freeze({ name: fieldName, type: parsedType.source }),
      );
      parsedFields.push(parsedType);
    }
    all[name] = Object.freeze(normalizedFields);
    parsed.set(name, Object.freeze(parsedFields));
  }

  const declaredDomain = all.EIP712Domain;
  if (!declaredDomain || declaredDomain.length === 0) fail("invalid-domain");
  for (const field of declaredDomain) {
    const standard = DOMAIN_FIELDS.find(
      (candidate) => candidate.name === field.name,
    );
    if (!standard || standard.type !== field.type) fail("invalid-domain");
  }

  const reachable = new Set<string>();
  const visiting = new Set<string>();
  const visit = (name: string) => {
    if (visiting.has(name)) fail("invalid-types");
    if (reachable.has(name)) return;
    visiting.add(name);
    const fields = parsed.get(name);
    if (!fields) fail("invalid-types");
    for (const field of fields) {
      if (field.kind === "struct") visit(field.base);
    }
    visiting.delete(name);
    reachable.add(name);
  };
  visit(primaryType);
  if (names.some((name) => name !== "EIP712Domain" && !reachable.has(name))) {
    fail("invalid-types");
  }

  const user: Record<string, readonly Eip712Field[]> = Object.create(
    null,
  ) as Record<string, readonly Eip712Field[]>;
  for (const name of names) {
    if (name !== "EIP712Domain") user[name] = all[name]!;
  }
  return {
    all: deepFreeze(all),
    user: deepFreeze(user),
    parsed,
  };
}

function normalizeInteger(value: JsonValue, type: ParsedType) {
  let text: string;
  if (typeof value === "number" && Number.isSafeInteger(value))
    text = String(value);
  else if (typeof value === "string" && DECIMAL_INTEGER.test(value))
    text = value;
  else fail("invalid-message");
  if (text.length > 79) fail("invalid-message");
  if (!type.signed && !UNSIGNED_DECIMAL_INTEGER.test(text))
    fail("invalid-message");

  let integer: bigint;
  try {
    integer = BigInt(text);
  } catch {
    fail("invalid-message");
  }
  const bits = BigInt(type.bits!);
  const minimum = type.signed ? -(1n << (bits - 1n)) : 0n;
  const maximum = type.signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
  if (integer < minimum || integer > maximum) fail("invalid-message");
  return integer.toString();
}

function normalizeAtomic(value: JsonValue, type: ParsedType): unknown {
  if (type.kind === "bool") {
    if (typeof value !== "boolean") fail("invalid-message");
    return value;
  }
  if (type.kind === "address")
    return canonicalAddress(value, "invalid-message");
  if (type.kind === "string") {
    if (
      typeof value !== "string" ||
      !isValidUnicode(value) ||
      byteLength(value) > MAX_EIP712_STRING_BYTES
    ) {
      fail("invalid-message");
    }
    return value;
  }
  if (type.kind === "bytes") {
    if (typeof value !== "string" || !HEX_BYTES.test(value))
      fail("invalid-message");
    const length = (value.length - 2) / 2;
    if (
      type.bytes !== undefined
        ? length !== type.bytes
        : length > MAX_EIP712_BYTES_LENGTH
    ) {
      fail("invalid-message");
    }
    return value.toLowerCase();
  }
  if (type.kind === "integer") return normalizeInteger(value, type);
  fail("invalid-message");
}

function normalizeStruct(
  value: JsonValue,
  typeName: string,
  types: ValidatedTypes,
): Readonly<Record<string, unknown>> {
  if (!isJsonObject(value)) fail("invalid-message");
  const fields = types.all[typeName];
  const parsedFields = types.parsed.get(typeName);
  if (
    !fields ||
    !parsedFields ||
    !exactKeys(
      value,
      fields.map((field) => field.name),
    )
  ) {
    fail(typeName === "EIP712Domain" ? "invalid-domain" : "invalid-message");
  }
  const output: Record<string, unknown> = Object.create(null) as Record<
    string,
    unknown
  >;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index];
    const parsedType = parsedFields[index];
    if (!field || !parsedType) fail("invalid-types");
    output[field.name] = normalizeValue(
      value[field.name]!,
      parsedType,
      types,
      parsedType.dimensions.length - 1,
    );
  }
  return deepFreeze(output);
}

function normalizeValue(
  value: JsonValue,
  type: ParsedType,
  types: ValidatedTypes,
  dimensionIndex: number,
): unknown {
  if (dimensionIndex >= 0) {
    if (!Array.isArray(value) || value.length > MAX_EIP712_ARRAY_LENGTH) {
      fail("invalid-message");
    }
    const expectedLength = type.dimensions[dimensionIndex];
    if (expectedLength !== null && value.length !== expectedLength)
      fail("invalid-message");
    return Object.freeze(
      value.map((element) =>
        normalizeValue(element, type, types, dimensionIndex - 1),
      ),
    );
  }
  if (type.kind === "struct") return normalizeStruct(value, type.base, types);
  return normalizeAtomic(value, type);
}

function normalizeRequester(value: unknown): Eip712Requester {
  if (value === null || typeof value !== "object") {
    fail("invalid-requester");
  }
  let suppliedLabel: unknown;
  let suppliedUrl: unknown;
  try {
    if (
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    ) {
      fail("invalid-requester");
    }
    const ownKeys = Reflect.ownKeys(value);
    if (
      ownKeys.some((key) => typeof key !== "string") ||
      !ownKeys.every((key) => key === "label" || key === "url")
    ) {
      fail("invalid-requester");
    }
    const captured = Object.create(null) as Record<string, unknown>;
    for (const key of ownKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-requester");
      }
      captured[key as string] = descriptor.value;
    }
    suppliedLabel = captured.label;
    suppliedUrl = captured.url;
  } catch {
    fail("invalid-requester");
  }
  if (
    typeof suppliedLabel !== "string" ||
    suppliedLabel.length > MAX_EIP712_REQUESTER_LABEL_LENGTH ||
    !isValidUnicode(suppliedLabel) ||
    hasUnsafeCharacter(suppliedLabel)
  ) {
    fail("invalid-requester");
  }
  const label =
    suppliedLabel.replace(/\s+/gu, " ").trim() || "Unknown requester";
  if (label.length > MAX_EIP712_REQUESTER_LABEL_LENGTH)
    fail("invalid-requester");

  if (suppliedUrl !== undefined && typeof suppliedUrl !== "string")
    fail("invalid-requester");
  const urlText = suppliedUrl?.trim();
  if (
    urlText !== undefined &&
    (!isValidUnicode(urlText) ||
      urlText.length > MAX_EIP712_REQUESTER_URL_LENGTH)
  ) {
    fail("invalid-requester");
  }
  if (!urlText) return Object.freeze({ label, verified: false });
  try {
    const url = new URL(urlText);
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      !url.hostname ||
      url.username ||
      url.password
    ) {
      fail("invalid-requester");
    }
    const normalizedUrl = url.toString();
    if (normalizedUrl.length > MAX_EIP712_REQUESTER_URL_LENGTH)
      fail("invalid-requester");
    return Object.freeze({ label, url: normalizedUrl, verified: false });
  } catch (error) {
    if (error instanceof Eip712ReviewError) throw error;
    fail("invalid-requester");
  }
}

function hasUnsafeCharacter(value: string) {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (
      codePoint === undefined ||
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      /\p{Cf}/u.test(character)
    ) {
      return true;
    }
  }
  return false;
}

function displayString(value: string) {
  let output = "";
  let changed = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) fail("invalid-message");
    if (character === "\\") {
      // Literal backslashes must remain distinguishable from the \u{...}
      // notation used below for signed control characters.
      output += "\\\\";
    } else if (
      codePoint <= 0x1f ||
      (codePoint >= 0x7f && codePoint <= 0x9f) ||
      codePoint === 0x2028 ||
      codePoint === 0x2029 ||
      (codePoint >= 0x202a && codePoint <= 0x202e) ||
      (codePoint >= 0x2066 && codePoint <= 0x2069) ||
      /\p{Cf}/u.test(character)
    ) {
      output += `\\u{${codePoint.toString(16).toUpperCase()}}`;
      changed = true;
    } else output += character;
  }
  return { value: output, changed };
}

function makeDisplayData(value: unknown): {
  readonly value: unknown;
  readonly changed: boolean;
} {
  if (typeof value === "string") return displayString(value);
  if (Array.isArray(value)) {
    let changed = false;
    const output = value.map((entry) => {
      const result = makeDisplayData(entry);
      changed ||= result.changed;
      return result.value;
    });
    return { value: Object.freeze(output), changed };
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const output: Record<string, unknown> = Object.create(null) as Record<
      string,
      unknown
    >;
    for (const [key, entry] of Object.entries(value)) {
      const result = makeDisplayData(entry);
      changed ||= result.changed;
      output[key] = result.value;
    }
    return { value: deepFreeze(output), changed };
  }
  return { value, changed: false };
}

function canonicalJson(value: unknown): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number"
  ) {
    return JSON.stringify(value);
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Readonly<Record<string, unknown>>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  fail("invalid-typed-data");
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const entry of Object.values(value)) deepFreeze(entry);
    Object.freeze(value);
  }
  return value;
}

/**
 * Converts an admitted eth_signTypedData_v4 request into a bounded review.
 * This domain slice neither advertises the method nor signs the resulting digest.
 */
export function createEip712Review(
  input: Eip712ReviewInput,
  nowSeconds: number,
): Eip712Review {
  if (
    typeof input.identity !== "string" ||
    input.identity.length === 0 ||
    input.identity.length > MAX_EIP712_IDENTITY_LENGTH ||
    !REQUEST_IDENTITY.test(input.identity)
  ) {
    fail("invalid-identity");
  }
  if (!Number.isSafeInteger(nowSeconds)) fail("invalid-expiry");
  if (
    !Number.isSafeInteger(input.expiresAt) ||
    input.expiresAt <= nowSeconds ||
    input.expiresAt - nowSeconds > MAX_EIP712_TTL_SECONDS
  ) {
    fail("invalid-expiry");
  }

  const chainId = canonicalChainId(input.chainId);
  const address = canonicalAddress(input.selectedAddress, "invalid-address");
  const payload = parseParams(input.params, address);
  const typedDataHex = utf8Hex(payload);
  const root = new StrictJsonParser(payload).parse();
  if (
    !isJsonObject(root) ||
    !exactKeys(root, ["types", "primaryType", "domain", "message"])
  ) {
    fail("invalid-typed-data");
  }
  if (typeof root.primaryType !== "string") fail("invalid-types");
  const types = validateTypes(root.types!, root.primaryType);
  const domain = normalizeStruct(root.domain!, "EIP712Domain", types);
  const message = normalizeStruct(root.message!, root.primaryType, types);
  const signedData: Eip712SignedData = deepFreeze({
    types: types.all,
    primaryType: root.primaryType,
    domain,
    message,
  });
  const display = makeDisplayData(signedData);
  const displayData = display.value as Eip712SignedData;
  const requester = normalizeRequester(input.requester);

  let domainSeparator: string;
  let messageHash: string;
  let digest: string;
  try {
    const encoderTypes = Object.fromEntries(
      Object.entries(types.user).map(([name, fields]) => [
        name,
        fields.map((field) => ({ ...field })),
      ]),
    );
    const domainTypes = {
      EIP712Domain: types.all.EIP712Domain!.map((field) => ({ ...field })),
    };
    domainSeparator = TypedDataEncoder.hashStruct(
      "EIP712Domain",
      domainTypes,
      domain,
    );
    const encoder = TypedDataEncoder.from(encoderTypes);
    if (encoder.primaryType !== root.primaryType) fail("invalid-types");
    messageHash = encoder.hash(message);
    digest = keccak256(concat(["0x1901", domainSeparator, messageHash]));
  } catch (error) {
    if (error instanceof Eip712ReviewError) throw error;
    fail("invalid-typed-data");
  }

  const risks: Eip712Risk[] = ["unverified-requester"];
  const domainChainId = domain.chainId;
  if (domainChainId === undefined) risks.push("domain-chain-missing");
  else if (domainChainId !== chainId.slice("eip155:".length)) {
    risks.push("domain-chain-mismatch");
  }
  const verifyingContract = domain.verifyingContract;
  if (verifyingContract === undefined) risks.push("verifying-contract-missing");
  else if (verifyingContract === ZERO_ADDRESS)
    risks.push("verifying-contract-zero");
  if (display.changed) risks.push("non-printing-characters");

  return Object.freeze({
    identity: input.identity,
    chainId,
    address,
    requester,
    expiresAt: input.expiresAt,
    version: "V4",
    typedDataHex,
    byteLength: (typedDataHex.length - 2) / 2,
    signedData,
    canonicalPayload: canonicalJson(signedData),
    displayData,
    domainSeparator,
    messageHash,
    digest,
    risks: Object.freeze(risks),
  });
}
