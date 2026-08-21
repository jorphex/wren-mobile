import { getAddress, toUtf8Bytes } from "ethers";

import type { Eip712Field, Eip712Requester, Eip712SignedData } from "./eip712";
import {
  MAX_EIP712_FIELDS_PER_TYPE,
  MAX_EIP712_IDENTITY_LENGTH,
  MAX_EIP712_BYTES_LENGTH,
  MAX_EIP712_JSON_DEPTH,
  MAX_EIP712_JSON_NODES,
  MAX_EIP712_PAYLOAD_BYTES,
  MAX_EIP712_REQUESTER_LABEL_LENGTH,
  MAX_EIP712_REQUESTER_URL_LENGTH,
  MAX_EIP712_STRING_BYTES,
  MAX_EIP712_TTL_SECONDS,
  MAX_EIP712_TYPE_NAME_LENGTH,
  MAX_EIP712_TYPES,
} from "./eip712";

const REQUEST_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const EIP155_CHAIN = /^eip155:([1-9][0-9]*)$/u;
const ADDRESS = /^0x[0-9a-f]{40}$/iu;
const HEX = /^0x(?:[0-9a-f]{2})*$/iu;
const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;
const INTEGER = /^(?:0|-?[1-9][0-9]*)$/u;
const UNSIGNED_INTEGER = /^(?:0|[1-9][0-9]*)$/u;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;
const MAX_UINT256 = (1n << 256n) - 1n;
const AMBIGUOUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const DOMAIN_FIELDS = Object.freeze([
  Object.freeze({ name: "name", type: "string" }),
  Object.freeze({ name: "version", type: "string" }),
  Object.freeze({ name: "chainId", type: "uint256" }),
  Object.freeze({ name: "verifyingContract", type: "address" }),
  Object.freeze({ name: "salt", type: "bytes32" }),
] as const);

type JsonScalar = null | boolean | number | string;
interface JsonObject {
  readonly [key: string]: Json;
}
type Json = JsonScalar | readonly Json[] | JsonObject;

export type Eip712V3CompatibilityRisk =
  | "unverified-requester"
  | "domain-chain-missing"
  | "domain-chain-mismatch"
  | "verifying-contract-missing"
  | "verifying-contract-zero"
  | "non-printing-characters";

export interface Eip712V3CompatibilityReview {
  readonly identity: string;
  readonly chainId: `eip155:${string}`;
  readonly address: string;
  readonly requester: Eip712Requester;
  readonly expiresAt: number;
  readonly version: "V3";
  /** No V3 digest is produced and this review is never a native signing request. */
  readonly signable: false;
  /** Exact admitted UTF-8 source bytes, never V4-reencoded. */
  readonly typedDataHex: string;
  readonly byteLength: number;
  readonly signedData: Eip712SignedData;
  readonly canonicalPayload: string;
  readonly displayData: Eip712SignedData;
  readonly risks: readonly Eip712V3CompatibilityRisk[];
}

export interface Eip712V3CompatibilityInput {
  readonly identity: string;
  readonly chainId: string;
  readonly selectedAddress: string;
  /** Exact legacy method params: [selected account address, raw JSON string]. */
  readonly params: unknown;
  /** Peer metadata remains unverified display context. */
  readonly requester: unknown;
  readonly expiresAt: number;
}

export type Eip712V3CompatibilityFailureCode =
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

export class Eip712V3CompatibilityError extends Error {
  constructor(readonly code: Eip712V3CompatibilityFailureCode) {
    super(code);
    this.name = "Eip712V3CompatibilityError";
  }
}

function fail(code: Eip712V3CompatibilityFailureCode): never {
  throw new Eip712V3CompatibilityError(code);
}

function isValidUnicode(value: string) {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function bytes(value: string, code: Eip712V3CompatibilityFailureCode) {
  if (!isValidUnicode(value)) fail(code);
  return toUtf8Bytes(value);
}

function hex(value: string) {
  return `0x${[...bytes(value, "invalid-json")]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")}`;
}

class StrictJsonParser {
  private position = 0;
  private nodes = 0;

  constructor(private readonly source: string) {}

  parse(): Json {
    this.whitespace();
    const value = this.value(0);
    this.whitespace();
    if (this.position !== this.source.length) fail("invalid-json");
    return value;
  }

  private value(depth: number): Json {
    if (depth > MAX_EIP712_JSON_DEPTH) fail("json-too-deep");
    this.nodes += 1;
    if (this.nodes > MAX_EIP712_JSON_NODES) fail("json-too-complex");
    const character = this.source[this.position];
    if (character === "{") return this.object(depth);
    if (character === "[") return this.array(depth);
    if (character === '"') return this.string();
    if (character === "t") return this.literal("true", true);
    if (character === "f") return this.literal("false", false);
    if (character === "n") return this.literal("null", null);
    if (
      character === "-" ||
      (character !== undefined && /[0-9]/u.test(character))
    ) {
      return this.number();
    }
    fail("invalid-json");
  }

  private object(depth: number): Readonly<Record<string, Json>> {
    this.position += 1;
    this.whitespace();
    const output = Object.create(null) as Record<string, Json>;
    if (this.take("}")) return output;
    while (true) {
      if (this.source[this.position] !== '"') fail("invalid-json");
      const key = this.string();
      if (AMBIGUOUS_KEYS.has(key)) fail("invalid-json");
      if (Object.prototype.hasOwnProperty.call(output, key))
        fail("duplicate-json-key");
      this.whitespace();
      if (!this.take(":")) fail("invalid-json");
      this.whitespace();
      output[key] = this.value(depth + 1);
      this.whitespace();
      if (this.take("}")) return output;
      if (!this.take(",")) fail("invalid-json");
      this.whitespace();
    }
  }

  private array(depth: number): readonly Json[] {
    this.position += 1;
    this.whitespace();
    const output: Json[] = [];
    if (this.take("]")) return output;
    while (true) {
      output.push(this.value(depth + 1));
      this.whitespace();
      if (this.take("]")) return output;
      if (!this.take(",")) fail("invalid-json");
      this.whitespace();
    }
  }

  private string(): string {
    this.position += 1;
    let output = "";
    while (this.position < this.source.length) {
      const character = this.source[this.position];
      if (character === '"') {
        this.position += 1;
        if (!isValidUnicode(output)) fail("invalid-json");
        return output;
      }
      if (character === undefined || character.charCodeAt(0) <= 0x1f)
        fail("invalid-json");
      if (character !== "\\") {
        output += character;
        this.position += 1;
        continue;
      }
      this.position += 1;
      const escape = this.source[this.position];
      this.position += 1;
      if (escape === '"' || escape === "\\" || escape === "/") output += escape;
      else if (escape === "b") output += "\b";
      else if (escape === "f") output += "\f";
      else if (escape === "n") output += "\n";
      else if (escape === "r") output += "\r";
      else if (escape === "t") output += "\t";
      else if (escape === "u") {
        const digits = this.source.slice(this.position, this.position + 4);
        if (!/^[0-9a-fA-F]{4}$/u.test(digits)) fail("invalid-json");
        output += String.fromCharCode(Number.parseInt(digits, 16));
        this.position += 4;
      } else fail("invalid-json");
    }
    fail("invalid-json");
  }

  private number(): number {
    const match = /^(?:0|-?[1-9][0-9]*)/u.exec(
      this.source.slice(this.position),
    );
    if (!match?.[0]) fail("invalid-json");
    this.position += match[0].length;
    const value = Number(match[0]);
    if (!Number.isSafeInteger(value)) fail("invalid-json");
    return value;
  }

  private literal<T extends Json>(source: string, value: T): T {
    if (
      this.source.slice(this.position, this.position + source.length) !== source
    ) {
      fail("invalid-json");
    }
    this.position += source.length;
    return value;
  }

  private whitespace() {
    while (
      this.position < this.source.length &&
      /\s/u.test(this.source[this.position]!)
    ) {
      const character = this.source[this.position]!;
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

  private take(character: string) {
    if (this.source[this.position] !== character) return false;
    this.position += 1;
    return true;
  }
}

function isObject(value: Json): value is Readonly<Record<string, Json>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function exactKeys(
  value: Json,
  keys: readonly string[],
): value is Readonly<Record<string, Json>> {
  return (
    isObject(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function chainId(value: unknown) {
  if (typeof value !== "string") fail("invalid-chain");
  const match = EIP155_CHAIN.exec(value);
  if (!match?.[1]) fail("invalid-chain");
  try {
    if (BigInt(match[1]) > MAX_UINT256) fail("invalid-chain");
  } catch {
    fail("invalid-chain");
  }
  return value as `eip155:${string}`;
}

function address(
  value: unknown,
  code: "invalid-address" | "invalid-params" | "invalid-message",
) {
  if (typeof value !== "string" || !ADDRESS.test(value)) fail(code);
  try {
    return getAddress(value).toLowerCase();
  } catch {
    fail(code);
  }
}

function requester(value: unknown): Eip712Requester {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("invalid-requester");
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype)
    fail("invalid-requester");
  const record = value as Record<string, unknown>;
  if (!Object.keys(record).every((key) => key === "label" || key === "url"))
    fail("invalid-requester");
  if (
    typeof record.label !== "string" ||
    record.label.length > MAX_EIP712_REQUESTER_LABEL_LENGTH
  ) {
    fail("invalid-requester");
  }
  if (!isValidUnicode(record.label) || unsafeText(record.label))
    fail("invalid-requester");
  const label =
    record.label.replace(/\s+/gu, " ").trim() || "Unknown requester";
  if (label.length > MAX_EIP712_REQUESTER_LABEL_LENGTH)
    fail("invalid-requester");
  if (record.url === undefined || record.url === "")
    return Object.freeze({ label, verified: false });
  if (
    typeof record.url !== "string" ||
    record.url.length > MAX_EIP712_REQUESTER_URL_LENGTH
  ) {
    fail("invalid-requester");
  }
  try {
    const url = new URL(record.url.trim());
    if (
      (url.protocol !== "https:" && url.protocol !== "http:") ||
      !url.hostname ||
      url.username ||
      url.password ||
      url.toString().length > MAX_EIP712_REQUESTER_URL_LENGTH
    ) {
      fail("invalid-requester");
    }
    return Object.freeze({ label, url: url.toString(), verified: false });
  } catch (error) {
    if (error instanceof Eip712V3CompatibilityError) throw error;
    fail("invalid-requester");
  }
}

function unsafeText(value: string) {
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

interface ParsedType {
  readonly type: string;
  readonly kind: "bool" | "address" | "string" | "bytes" | "integer" | "struct";
  readonly base: string;
  readonly bits?: number;
  readonly signed?: boolean;
  readonly fixedBytes?: number;
}

function parseType(value: unknown, declared: ReadonlySet<string>): ParsedType {
  if (
    typeof value !== "string" ||
    value.length > MAX_EIP712_TYPE_NAME_LENGTH ||
    value.includes("[")
  ) {
    fail("invalid-types");
  }
  if (value === "bool") return { type: value, kind: "bool", base: value };
  if (value === "address") return { type: value, kind: "address", base: value };
  if (value === "string") return { type: value, kind: "string", base: value };
  if (value === "bytes") return { type: value, kind: "bytes", base: value };
  const fixed = /^bytes([0-9]+)$/u.exec(value);
  if (fixed?.[1]) {
    const size = Number(fixed[1]);
    if (!Number.isSafeInteger(size) || size < 1 || size > 32)
      fail("invalid-types");
    return { type: value, kind: "bytes", base: value, fixedBytes: size };
  }
  const integer = /^(u?int)([0-9]+)$/u.exec(value);
  if (integer?.[1] && integer[2]) {
    const bits = Number(integer[2]);
    if (
      !Number.isSafeInteger(bits) ||
      bits < 8 ||
      bits > 256 ||
      bits % 8 !== 0
    ) {
      fail("invalid-types");
    }
    return {
      type: value,
      kind: "integer",
      base: value,
      bits,
      signed: integer[1] === "int",
    };
  }
  if (
    value === "int" ||
    value === "uint" ||
    /^(?:u?int|bytes)[0-9]*$/u.test(value)
  ) {
    fail("invalid-types");
  }
  if (
    !IDENTIFIER.test(value) ||
    !declared.has(value) ||
    value === "EIP712Domain"
  ) {
    fail("invalid-types");
  }
  return { type: value, kind: "struct", base: value };
}

interface Types {
  readonly fields: Readonly<Record<string, readonly Eip712Field[]>>;
  readonly parsed: ReadonlyMap<string, readonly ParsedType[]>;
}

function validateTypes(value: Json, primaryType: string): Types {
  if (!isObject(value)) fail("invalid-types");
  const names = Object.keys(value);
  if (
    names.length === 0 ||
    names.length > MAX_EIP712_TYPES ||
    !names.includes("EIP712Domain") ||
    !IDENTIFIER.test(primaryType) ||
    primaryType === "EIP712Domain" ||
    !names.includes(primaryType)
  ) {
    fail("invalid-types");
  }
  for (const name of names) {
    if (
      !IDENTIFIER.test(name) ||
      name.length > MAX_EIP712_TYPE_NAME_LENGTH ||
      AMBIGUOUS_KEYS.has(name) ||
      /^(?:bool|address|string|bytes|bytes[0-9]+|u?int[0-9]*|uint)$/u.test(name)
    ) {
      fail("invalid-types");
    }
  }
  const declared = new Set(names);
  const fields = Object.create(null) as Record<string, readonly Eip712Field[]>;
  const parsed = new Map<string, readonly ParsedType[]>();
  for (const name of names) {
    const definition = value[name];
    if (
      !Array.isArray(definition) ||
      definition.length === 0 ||
      definition.length > MAX_EIP712_FIELDS_PER_TYPE
    ) {
      fail("invalid-types");
    }
    const used = new Set<string>();
    const normalized: Eip712Field[] = [];
    const parsedFields: ParsedType[] = [];
    for (const field of definition) {
      if (!exactKeys(field, ["name", "type"]) || typeof field.name !== "string")
        fail("invalid-types");
      if (
        !IDENTIFIER.test(field.name) ||
        field.name.length > MAX_EIP712_TYPE_NAME_LENGTH ||
        AMBIGUOUS_KEYS.has(field.name) ||
        used.has(field.name)
      ) {
        fail("invalid-types");
      }
      used.add(field.name);
      const type = parseType(field.type, declared);
      normalized.push(Object.freeze({ name: field.name, type: type.type }));
      parsedFields.push(type);
    }
    fields[name] = Object.freeze(normalized);
    parsed.set(name, Object.freeze(parsedFields));
  }
  const domain = fields.EIP712Domain;
  if (!domain) fail("invalid-domain");
  for (const field of domain) {
    const standard = DOMAIN_FIELDS.find(
      (candidate) => candidate.name === field.name,
    );
    if (!standard || standard.type !== field.type) fail("invalid-domain");
  }
  const reachable = new Set<string>();
  const active = new Set<string>();
  const visit = (name: string) => {
    if (active.has(name)) fail("invalid-types");
    if (reachable.has(name)) return;
    active.add(name);
    for (const type of parsed.get(name) ?? [])
      if (type.kind === "struct") visit(type.base);
    active.delete(name);
    reachable.add(name);
  };
  visit(primaryType);
  if (names.some((name) => name !== "EIP712Domain" && !reachable.has(name)))
    fail("invalid-types");
  return { fields: deepFreeze(fields), parsed };
}

function normalizeInteger(value: Json, type: ParsedType) {
  const text =
    typeof value === "number" && Number.isSafeInteger(value)
      ? String(value)
      : typeof value === "string" && INTEGER.test(value)
        ? value
        : undefined;
  if (
    !text ||
    text.length > 79 ||
    (!type.signed && !UNSIGNED_INTEGER.test(text))
  ) {
    fail("invalid-message");
  }
  const integer = BigInt(text);
  const bits = BigInt(type.bits!);
  const minimum = type.signed ? -(1n << (bits - 1n)) : 0n;
  const maximum = type.signed ? (1n << (bits - 1n)) - 1n : (1n << bits) - 1n;
  if (integer < minimum || integer > maximum) fail("invalid-message");
  return integer.toString();
}

function normalizeAtomic(value: Json, type: ParsedType): unknown {
  if (type.kind === "bool") {
    if (typeof value !== "boolean") fail("invalid-message");
    return value;
  }
  if (type.kind === "address") return address(value, "invalid-message");
  if (type.kind === "string") {
    if (
      typeof value !== "string" ||
      bytes(value, "invalid-message").length > MAX_EIP712_STRING_BYTES
    ) {
      fail("invalid-message");
    }
    return value;
  }
  if (type.kind === "bytes") {
    if (typeof value !== "string" || !HEX.test(value)) fail("invalid-message");
    const length = (value.length - 2) / 2;
    if (
      type.fixedBytes === undefined
        ? length > MAX_EIP712_BYTES_LENGTH
        : length !== type.fixedBytes
    ) {
      fail("invalid-message");
    }
    return value.toLowerCase();
  }
  if (type.kind === "integer") return normalizeInteger(value, type);
  fail("invalid-message");
}

function normalizeStruct(
  value: Json,
  typeName: string,
  types: Types,
): Readonly<Record<string, unknown>> {
  if (!isObject(value))
    fail(typeName === "EIP712Domain" ? "invalid-domain" : "invalid-message");
  const fields = types.fields[typeName];
  const parsed = types.parsed.get(typeName);
  if (
    !fields ||
    !parsed ||
    !exactKeys(
      value,
      fields.map((field) => field.name),
    )
  ) {
    fail(typeName === "EIP712Domain" ? "invalid-domain" : "invalid-message");
  }
  const output = Object.create(null) as Record<string, unknown>;
  for (let index = 0; index < fields.length; index += 1) {
    const field = fields[index]!;
    const type = parsed[index]!;
    output[field.name] =
      type.kind === "struct"
        ? normalizeStruct(value[field.name]!, type.base, types)
        : normalizeAtomic(value[field.name]!, type);
  }
  return deepFreeze(output);
}

function display(value: unknown): {
  readonly value: unknown;
  readonly changed: boolean;
} {
  if (typeof value === "string") {
    let changed = false;
    let output = "";
    for (const character of value) {
      const codePoint = character.codePointAt(0);
      if (codePoint === undefined) fail("invalid-message");
      if (
        codePoint <= 0x1f ||
        (codePoint >= 0x7f && codePoint <= 0x9f) ||
        (codePoint >= 0x202a && codePoint <= 0x202e) ||
        (codePoint >= 0x2066 && codePoint <= 0x2069) ||
        /\p{Cf}/u.test(character)
      ) {
        output += `\\u{${codePoint.toString(16).toUpperCase()}}`;
        changed = true;
      } else if (character === "\\") output += "\\\\";
      else output += character;
    }
    return { value: output, changed };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const output = value.map((entry) => {
      const result = display(entry);
      changed ||= result.changed;
      return result.value;
    });
    return { value: Object.freeze(output), changed };
  }
  if (value !== null && typeof value === "object") {
    let changed = false;
    const output = Object.create(null) as Record<string, unknown>;
    for (const [key, entry] of Object.entries(value)) {
      const result = display(entry);
      changed ||= result.changed;
      output[key] = result.value;
    }
    return { value: deepFreeze(output), changed };
  }
  return { value, changed: false };
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "number")
    return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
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
 * Recognizes only a strict safe V3 subset for presentation. It deliberately
 * produces no digest and has no path to native signing or capability exposure.
 */
export function createEip712V3CompatibilityReview(
  input: Eip712V3CompatibilityInput,
  nowSeconds: number,
): Eip712V3CompatibilityReview {
  if (
    typeof input.identity !== "string" ||
    input.identity.length === 0 ||
    input.identity.length > MAX_EIP712_IDENTITY_LENGTH ||
    !REQUEST_IDENTITY.test(input.identity)
  ) {
    fail("invalid-identity");
  }
  if (
    !Number.isSafeInteger(nowSeconds) ||
    !Number.isSafeInteger(input.expiresAt)
  )
    fail("invalid-expiry");
  if (
    input.expiresAt <= nowSeconds ||
    input.expiresAt - nowSeconds > MAX_EIP712_TTL_SECONDS
  ) {
    fail("invalid-expiry");
  }
  const requestChainId = chainId(input.chainId);
  const selectedAddress = address(input.selectedAddress, "invalid-address");
  if (!Array.isArray(input.params) || input.params.length !== 2)
    fail("invalid-params");
  const [suppliedAddress, payload] = input.params;
  if (
    address(suppliedAddress, "invalid-params") !== selectedAddress ||
    typeof payload !== "string"
  ) {
    fail("invalid-params");
  }
  if (payload.length > MAX_EIP712_PAYLOAD_BYTES) fail("payload-too-large");
  const payloadBytes = bytes(payload, "invalid-json");
  if (payloadBytes.length > MAX_EIP712_PAYLOAD_BYTES) fail("payload-too-large");
  const root = new StrictJsonParser(payload).parse();
  if (
    !exactKeys(root, ["types", "primaryType", "domain", "message"]) ||
    typeof root.primaryType !== "string"
  ) {
    fail("invalid-typed-data");
  }
  const types = validateTypes(root.types!, root.primaryType);
  const domain = normalizeStruct(root.domain!, "EIP712Domain", types);
  const message = normalizeStruct(root.message!, root.primaryType, types);
  const signedData = deepFreeze({
    types: types.fields,
    primaryType: root.primaryType,
    domain,
    message,
  }) as Eip712SignedData;
  const rendered = display(signedData);
  const displayData = rendered.value as Eip712SignedData;
  const risks: Eip712V3CompatibilityRisk[] = ["unverified-requester"];
  const domainChain = domain.chainId;
  if (domainChain === undefined) risks.push("domain-chain-missing");
  else if (domainChain !== requestChainId.slice("eip155:".length))
    risks.push("domain-chain-mismatch");
  const verifyingContract = domain.verifyingContract;
  if (verifyingContract === undefined) risks.push("verifying-contract-missing");
  else if (verifyingContract === ZERO_ADDRESS)
    risks.push("verifying-contract-zero");
  if (rendered.changed) risks.push("non-printing-characters");
  return Object.freeze({
    identity: input.identity,
    chainId: requestChainId,
    address: selectedAddress,
    requester: requester(input.requester),
    expiresAt: input.expiresAt,
    version: "V3",
    signable: false,
    typedDataHex: hex(payload),
    byteLength: payloadBytes.length,
    signedData,
    canonicalPayload: canonicalJson(signedData),
    displayData,
    risks: Object.freeze(risks),
  });
}
