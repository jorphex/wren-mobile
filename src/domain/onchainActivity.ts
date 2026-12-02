import { Interface, id } from "ethers";
import { z } from "zod";

import type { Eip155ChainId } from "./chain";
import { findReviewedTokenCatalogEntry } from "./reviewedTokenCatalog";
import { isWeth9Contract } from "./rpcEvidence";
import { decodeTokenAuthorization } from "./tokenAuthorization";

export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
export const PERMIT2_ADDRESS = "0x000000000022d473030f116ddee9f6b43ac78ba3";

const permit2Deployments: Readonly<Partial<Record<Eip155ChainId, string>>> = {
  "eip155:1":
    "0xc67d1657868aa5146eaf24fb879fb1fdec3d2d493b3683a61c9c2f4fb2851131",
  "eip155:10":
    "0x375714c2c948abd47bf468552c0a842d0e8002ca721efd85061a1297d6824617",
  "eip155:56":
    "0x48774d936722dd7002887f307f58bcddb3eeabad39149e7dcb5c08e4ebe3310f",
  "eip155:137":
    "0xdb0dd198c1767513d04589d8b3da05423ddc97e543440f84afe0e216693af9bb",
  "eip155:4663":
    "0x5208783f52488f7d3493e5e38311ab707c1d75457fe472a19b0b4d57d66a7fca",
  "eip155:8453":
    "0xa67739abc3ede9dbdc0491636c67d6a14ac07fab9030c3f509b1eb7b11dff8ed",
  "eip155:42161":
    "0x9e51dcb64cf56fc09a82cb41edbc17c6a2250f18dbd1b91e884c0aca02acd57c",
  "eip155:43114":
    "0x081beff14e75c5a5c1e60740445f58d54ba0fef228148a11d3e4287dc3551cbb",
};

export const permit2CodeHash = (chainId: Eip155ChainId) =>
  permit2Deployments[chainId];

export const permit2 = new Interface([
  "event Approval(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration)",
  "event Permit(address indexed owner, address indexed token, address indexed spender, uint160 amount, uint48 expiration, uint48 nonce)",
  "event Lockdown(address indexed owner, address token, address spender)",
  "function allowance(address owner, address token, address spender) view returns (uint160 amount, uint48 expiration, uint48 nonce)",
  "function lockdown(tuple(address token, address spender)[] approvals)",
]);

export const PERMIT2_INDEXED_TOKEN_TOPICS = ["Approval", "Permit"].map(
  (event) => permit2.getEvent(event)!.topicHash,
);
export const PERMIT2_TOPICS = [
  ...PERMIT2_INDEXED_TOKEN_TOPICS,
  permit2.getEvent("Lockdown")!.topicHash,
];
export const APPROVAL_TOPIC = id("Approval(address,address,uint256)");
export const OPERATOR_TOPIC = id("ApprovalForAll(address,address,bool)");
export const TRANSFER_TOPIC = id("Transfer(address,address,uint256)");
export const MULTI_TRANSFER_TOPICS = [
  id("TransferSingle(address,address,address,uint256,uint256)"),
  id("TransferBatch(address,address,address,uint256[],uint256[])"),
];

const address = z.string().regex(/^0x[0-9a-f]{40}$/u);
const hash = z.string().regex(/^0x[0-9a-f]{64}$/u);
const quantity = z.string().regex(/^0x(?:0|[1-9a-f][0-9a-f]{0,63})$/u);
export const approvalPermissionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("erc20"), token: address, spender: address }),
  z.object({ kind: z.literal("permit2"), token: address, spender: address }),
  z.object({
    kind: z.literal("nft-operator"),
    token: address,
    spender: address,
  }),
  z.object({
    kind: z.literal("nft-token"),
    token: address,
    spender: address,
    tokenId: quantity,
  }),
]);

export type ApprovalPermission = z.infer<typeof approvalPermissionSchema>;
export function permissionKey(permission: ApprovalPermission): string {
  return [
    permission.kind,
    permission.token,
    permission.spender,
    permission.kind === "nft-token" ? permission.tokenId : "",
  ].join("/");
}

const action = z.enum([
  "Wrap ETH",
  "Unwrap WETH",
  "Approve token",
  "Revoke token allowance",
  "Approve NFT",
  "Revoke NFT approval",
  "Approve NFT operator",
  "Revoke NFT operator",
  "Approve via Permit2",
  "Revoke via Permit2",
  "Send",
  "Receive",
  "Send tokens",
  "Receive tokens",
  "Token transfer",
  "Contract call",
  "Contract deployment",
]);

export type OnchainAction = z.infer<typeof action>;
export const MAX_HISTORY_PERMISSIONS = 64;
export const MAX_HISTORY_INCOMING_ERC20_CONTRACTS = 32;
export const onchainObservationSchema = z.object({
  transactionHash: hash,
  blockHash: hash,
  blockNumber: z.number().int().nonnegative(),
  timestampMs: z.number().int().nonnegative().max(8_640_000_000_000_000),
  from: address,
  to: address.nullable(),
  value: quantity,
  success: z.boolean(),
  action,
  approvals: z.array(approvalPermissionSchema).max(MAX_HISTORY_PERMISSIONS),
  incomingErc20Contracts: z
    .array(address)
    .max(MAX_HISTORY_INCOMING_ERC20_CONTRACTS)
    .optional(),
});

export type OnchainObservation = z.infer<typeof onchainObservationSchema>;

export function namedActivityCall(
  chainId: Eip155ChainId,
  to: string | null,
  input: string,
  value: bigint,
): OnchainAction | undefined {
  if (!to) return;
  if (isWeth9Contract(chainId, to)) {
    if (input === "0xd0e30db0") return "Wrap ETH";
    if (value === 0n && /^0x2e1a7d4d[0-9a-f]{64}$/u.test(input))
      return "Unwrap WETH";
  }
  if (value !== 0n) return;
  const approval = decodeTokenAuthorization(input);
  if (
    approval?.kind === "approval" &&
    findReviewedTokenCatalogEntry(chainId, to)
  )
    return approval.amount === 0n ? "Revoke token allowance" : "Approve token";
  return;
}

export const addressTopic = (value: string) =>
  `0x${value.slice(2).padStart(64, "0")}`;

export function topicAddress(value: string | undefined): string | undefined {
  if (value && /^0x0{24}[0-9a-f]{40}$/u.test(value))
    return `0x${value.slice(26)}`;
  return;
}

export type HistoryEvent = {
  readonly address: string;
  readonly topics: readonly string[];
  readonly data: string;
};

export function approvalEvent(
  event: HistoryEvent,
  owner: string,
  verifiedPermit2: boolean,
): { action: OnchainAction; permission?: ApprovalPermission } | undefined {
  const { address: token, topics, data } = event;
  if (topics[1] !== addressTopic(owner) || token === ZERO_ADDRESS) return;
  const spender = topicAddress(topics[2]);
  const word = /^0x[0-9a-f]{64}$/u.test(data);
  if (topics[0] === APPROVAL_TOPIC && spender !== undefined) {
    if (topics.length === 3 && word && spender !== ZERO_ADDRESS) {
      return BigInt(data) === 0n
        ? { action: "Revoke token allowance" }
        : {
            action: "Approve token",
            permission: { kind: "erc20", token, spender },
          };
    }
    if (topics.length === 4 && topics[3] && data === "0x") {
      return spender === ZERO_ADDRESS
        ? { action: "Revoke NFT approval" }
        : {
            action: "Approve NFT",
            permission: {
              kind: "nft-token",
              token,
              spender,
              tokenId: `0x${BigInt(topics[3]).toString(16)}`,
            },
          };
    }
  }
  if (
    topics[0] === OPERATOR_TOPIC &&
    topics.length === 3 &&
    spender &&
    spender !== ZERO_ADDRESS &&
    word
  ) {
    if (BigInt(data) === 0n) return { action: "Revoke NFT operator" };
    if (BigInt(data) === 1n)
      return {
        action: "Approve NFT operator",
        permission: { kind: "nft-operator", token, spender },
      };
  }
  if (
    !verifiedPermit2 ||
    token !== PERMIT2_ADDRESS ||
    !PERMIT2_TOPICS.includes(topics[0] ?? "") ||
    !/^0x(?:[0-9a-f]{64}){2,3}$/u.test(data)
  )
    return;
  try {
    const parsed = permit2.parseLog({ topics: [...topics], data });
    if (!parsed) return;
    const canonical = permit2.encodeEventLog(parsed.fragment, parsed.args);
    if (
      canonical.data !== data ||
      canonical.topics.join("/") !== topics.join("/")
    )
      return;
    const permitToken = parsed.args.getValue("token").toLowerCase() as string;
    const permitSpender = parsed.args
      .getValue("spender")
      .toLowerCase() as string;
    if (permitToken === ZERO_ADDRESS || permitSpender === ZERO_ADDRESS) return;
    return parsed.name === "Lockdown" || parsed.args.getValue("amount") === 0n
      ? { action: "Revoke via Permit2" }
      : {
          action: "Approve via Permit2",
          permission: {
            kind: "permit2",
            token: permitToken,
            spender: permitSpender,
          },
        };
  } catch {
    return;
  }
}
