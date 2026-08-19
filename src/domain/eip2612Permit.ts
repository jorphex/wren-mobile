import {
  createEip712Review,
  type Eip712Field,
  type Eip712Review,
  type Eip712ReviewInput,
} from "./eip712";

const INPUT_KEYS = Object.freeze([
  "identity",
  "chainId",
  "selectedAddress",
  "params",
  "requester",
  "expiresAt",
] as const);
const PERMIT_FIELDS = Object.freeze([
  Object.freeze({ name: "owner", type: "address" }),
  Object.freeze({ name: "spender", type: "address" }),
  Object.freeze({ name: "value", type: "uint256" }),
  Object.freeze({ name: "nonce", type: "uint256" }),
  Object.freeze({ name: "deadline", type: "uint256" }),
] as const);
const DOMAIN_FIELDS = Object.freeze([
  Object.freeze({ name: "name", type: "string" }),
  Object.freeze({ name: "version", type: "string" }),
  Object.freeze({ name: "chainId", type: "uint256" }),
  Object.freeze({ name: "verifyingContract", type: "address" }),
] as const);
const ADDRESS = /^0x[0-9a-f]{40}$/;
const UINT256 = /^(?:0|[1-9][0-9]{0,77})$/;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;
const MAX_UINT256 = ((1n << 256n) - 1n).toString(10);

export type Eip2612PermitRisk =
  "token-spend-authority" | "maximum-amount" | "expired" | "zero-spender";

export interface Eip2612PermitAuthority {
  readonly kind: "eip2612-permit";
  readonly version: 1;
  readonly owner: string;
  readonly spender: string;
  readonly value: string;
  readonly nonce: string;
  readonly deadline: string;
  readonly verifyingContract: string;
  readonly domainChainId: string;
  readonly grantsAuthority: boolean;
  readonly maximumAmount: boolean;
  readonly expired: boolean;
  readonly risks: readonly Eip2612PermitRisk[];
}

export type Eip2612PermitAnalysis =
  | Readonly<{ readonly recognized: false }>
  | Readonly<{
      readonly recognized: true;
      readonly authority: Eip2612PermitAuthority;
    }>;

export interface Eip712PermitAnalysis {
  readonly review: Eip712Review;
  readonly permit: Eip2612PermitAnalysis;
}

export type Eip2612PermitFailureCode =
  "invalid-clock" | "invalid-review" | "owner-mismatch";

export class Eip2612PermitError extends Error {
  constructor(readonly code: Eip2612PermitFailureCode) {
    super(code);
    this.name = "Eip2612PermitError";
  }
}

type ExactRecord = Record<string, unknown>;

function fail(code: Eip2612PermitFailureCode): never {
  throw new Eip2612PermitError(code);
}

function captureInput(input: unknown): Eip712ReviewInput {
  try {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      fail("invalid-review");
    }
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      (prototype !== Object.prototype && prototype !== null) ||
      keys.length !== INPUT_KEYS.length ||
      keys.some(
        (key) =>
          typeof key !== "string" ||
          !(INPUT_KEYS as readonly string[]).includes(key),
      )
    ) {
      fail("invalid-review");
    }

    const captured = Object.create(null) as ExactRecord;
    for (const key of INPUT_KEYS) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        fail("invalid-review");
      }
      captured[key] = descriptor.value;
    }

    return Object.freeze({
      identity: captured.identity,
      chainId: captured.chainId,
      selectedAddress: captured.selectedAddress,
      params: captureParams(captured.params),
      requester: captured.requester,
      expiresAt: captured.expiresAt,
    }) as Eip712ReviewInput;
  } catch {
    fail("invalid-review");
  }
}

function captureParams(input: unknown): readonly [unknown, unknown] {
  try {
    if (!Array.isArray(input)) fail("invalid-review");
    const prototype = Object.getPrototypeOf(input);
    const keys = Reflect.ownKeys(input);
    if (
      prototype !== Array.prototype ||
      keys.length !== 3 ||
      !keys.includes("0") ||
      !keys.includes("1") ||
      !keys.includes("length") ||
      keys.some((key) => typeof key !== "string")
    ) {
      fail("invalid-review");
    }

    const length = Object.getOwnPropertyDescriptor(input, "length");
    const first = Object.getOwnPropertyDescriptor(input, "0");
    const second = Object.getOwnPropertyDescriptor(input, "1");
    if (
      !length ||
      length.enumerable ||
      !("value" in length) ||
      length.value !== 2 ||
      !first?.enumerable ||
      !("value" in first) ||
      !second?.enumerable ||
      !("value" in second)
    ) {
      fail("invalid-review");
    }
    return Object.freeze([first.value, second.value]);
  } catch {
    fail("invalid-review");
  }
}

function matchesFields(
  actual: readonly Eip712Field[] | undefined,
  expected: readonly Eip712Field[],
): boolean {
  return (
    actual?.length === expected.length &&
    expected.every(
      (field, index) =>
        actual[index]?.name === field.name &&
        actual[index]?.type === field.type,
    )
  );
}

function readAuthorityString(value: unknown, pattern: RegExp): string {
  if (typeof value !== "string" || !pattern.test(value)) {
    fail("invalid-review");
  }
  return value;
}

function classifyPermit(
  review: Eip712Review,
  nowSeconds: number,
): Eip2612PermitAnalysis {
  const { signedData } = review;
  if (
    signedData.primaryType !== "Permit" ||
    !matchesFields(signedData.types.Permit, PERMIT_FIELDS) ||
    !matchesFields(signedData.types.EIP712Domain, DOMAIN_FIELDS)
  ) {
    return Object.freeze({ recognized: false });
  }

  const owner = readAuthorityString(signedData.message.owner, ADDRESS);
  const spender = readAuthorityString(signedData.message.spender, ADDRESS);
  const value = readAuthorityString(signedData.message.value, UINT256);
  const nonce = readAuthorityString(signedData.message.nonce, UINT256);
  const deadline = readAuthorityString(signedData.message.deadline, UINT256);
  const verifyingContract = readAuthorityString(
    signedData.domain.verifyingContract,
    ADDRESS,
  );
  const domainChainId = readAuthorityString(signedData.domain.chainId, UINT256);
  if (owner !== review.address) fail("owner-mismatch");

  const grantsAuthority = value !== "0";
  const maximumAmount = value === MAX_UINT256;
  const expired = BigInt(deadline) < BigInt(nowSeconds);
  const risks: Eip2612PermitRisk[] = [];
  if (grantsAuthority) risks.push("token-spend-authority");
  if (maximumAmount) risks.push("maximum-amount");
  if (expired) risks.push("expired");
  if (spender === ZERO_ADDRESS) risks.push("zero-spender");

  const authority: Eip2612PermitAuthority = Object.freeze({
    kind: "eip2612-permit",
    version: 1,
    owner,
    spender,
    value,
    nonce,
    deadline,
    verifyingContract,
    domainChainId,
    grantsAuthority,
    maximumAmount,
    expired,
    risks: Object.freeze(risks),
  });
  return Object.freeze({ recognized: true, authority });
}

/**
 * Creates the generic EIP-712 review and a display-only EIP-2612 projection.
 * Exact typed-data bytes remain the sole signing authority.
 */
export function createEip712PermitAnalysis(
  input: Eip712ReviewInput,
  nowSeconds: number,
): Readonly<{
  readonly review: Eip712Review;
  readonly permit: Eip2612PermitAnalysis;
}> {
  if (!Number.isSafeInteger(nowSeconds) || nowSeconds < 0) {
    fail("invalid-clock");
  }
  const captured = captureInput(input);
  let review: Eip712Review;
  try {
    review = createEip712Review(captured, nowSeconds);
  } catch {
    fail("invalid-review");
  }
  return Object.freeze({ review, permit: classifyPermit(review, nowSeconds) });
}
