import { getAddress } from "ethers";

/** Exact standard ABI shapes only; recognition never proves a contract's behavior. */
export type TokenAuthorization =
  | Readonly<{ kind: "approval"; spender: string; amount: bigint }>
  | Readonly<{ kind: "operator"; spender: string; approved: boolean }>;

export function decodeTokenAuthorization(
  data: unknown,
): TokenAuthorization | undefined {
  if (typeof data !== "string" || !/^0x[0-9a-fA-F]{136}$/u.test(data)) return;
  const hex = data.slice(2).toLowerCase();
  if (hex.slice(8, 32) !== "0".repeat(24)) return;
  const spender = getAddress(`0x${hex.slice(32, 72)}`);
  const amount = BigInt(`0x${hex.slice(72)}`);
  if (hex.startsWith("095ea7b3"))
    return Object.freeze({ kind: "approval", spender, amount });
  if (hex.startsWith("a22cb465") && amount <= 1n)
    return Object.freeze({
      kind: "operator",
      spender,
      approved: amount === 1n,
    });
  return;
}

export function tokenAuthorizationRisk(
  data: unknown,
): "maximum-token-approval" | "token-operator-approval" | undefined {
  const authorization = decodeTokenAuthorization(data);
  if (
    authorization?.kind === "approval" &&
    authorization.amount === (1n << 256n) - 1n
  )
    return "maximum-token-approval";
  if (authorization?.kind === "operator" && authorization.approved)
    return "token-operator-approval";
  return;
}
