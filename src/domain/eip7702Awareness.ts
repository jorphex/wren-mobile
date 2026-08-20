import { getAddress, keccak256 } from "ethers";

/** Must not accept more raw code than one configured RPC response can carry. */
const MAX_ACCOUNT_CODE_BYTES = 64 * 1024;
const CODE = /^0x(?:[0-9a-fA-F]{2})*$/;
const DELEGATION = /^0xef0100([0-9a-f]{40})$/i;

export type Eip7702AccountCode =
  | Readonly<{ readonly kind: "empty"; readonly codeHash: string }>
  | Readonly<{
      readonly kind: "delegated";
      readonly codeHash: string;
      /** The one EIP-7702 pointer encoded in this account's exact code. */
      readonly delegate: `0x${string}`;
    }>
  | Readonly<{ readonly kind: "contract"; readonly codeHash: string }>;

/**
 * Strictly parse an RPC `eth_getCode` value without following any delegation.
 * The caller decides whether one explicitly bounded first-hop read is useful.
 */
export function parseEip7702AccountCode(value: unknown): Eip7702AccountCode {
  if (
    typeof value !== "string" ||
    value.length > MAX_ACCOUNT_CODE_BYTES * 2 + 2 ||
    !CODE.test(value)
  ) {
    throw new Error("Invalid account code evidence");
  }
  const codeHash = keccak256(value);
  if (value === "0x") return Object.freeze({ kind: "empty", codeHash });

  const match = DELEGATION.exec(value);
  if (!match?.[1]) return Object.freeze({ kind: "contract", codeHash });
  const delegate = getAddress(`0x${match[1]}`) as `0x${string}`;
  if (delegate === "0x0000000000000000000000000000000000000000") {
    throw new Error("Invalid zero EIP-7702 delegation");
  }
  return Object.freeze({ kind: "delegated", codeHash, delegate });
}

export type Eip7702AwarenessObservation =
  | Readonly<{
      readonly status: "none";
      readonly chainId: `eip155:${string}`;
      readonly chainName: string;
      readonly source: "configured-rpc";
      readonly block: Readonly<{
        readonly number: string;
        readonly hash: string;
      }>;
      readonly configFingerprint: string;
    }>
  | Readonly<{
      readonly status: "delegated" | "nested" | "empty-delegate-code";
      readonly chainId: `eip155:${string}`;
      readonly chainName: string;
      readonly source: "configured-rpc";
      readonly block: Readonly<{
        readonly number: string;
        readonly hash: string;
      }>;
      readonly configFingerprint: string;
      readonly delegationCodeHash: string;
      readonly delegate: `0x${string}`;
      readonly delegateCodeHash: string;
    }>;

/** Build a public, first-hop-only presentation record from exact code evidence. */
export function createEip7702AwarenessObservation(
  chain: Readonly<{ id: `eip155:${string}`; name: string }>,
  configFingerprint: string,
  block: Readonly<{ number: string; hash: string }>,
  accountCode: Eip7702AccountCode,
  delegateCode?: Eip7702AccountCode,
): Eip7702AwarenessObservation {
  const shared = {
    chainId: chain.id,
    chainName: chain.name,
    source: "configured-rpc" as const,
    block: Object.freeze({ ...block }),
    configFingerprint,
  };
  if (accountCode.kind !== "delegated") {
    if (delegateCode !== undefined) throw new Error("Unexpected delegate code");
    return Object.freeze({ status: "none" as const, ...shared });
  }
  if (!delegateCode) throw new Error("Missing first delegate code");
  return Object.freeze({
    status:
      delegateCode.kind === "delegated"
        ? ("nested" as const)
        : delegateCode.kind === "empty"
          ? ("empty-delegate-code" as const)
          : ("delegated" as const),
    ...shared,
    delegationCodeHash: accountCode.codeHash,
    delegate: accountCode.delegate,
    delegateCodeHash: delegateCode.codeHash,
  });
}
