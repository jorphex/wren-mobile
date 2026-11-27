import profiles from "../../modules/wren-vault/chainSigningProfiles.json";
import {
  canonicalizeEip155ChainId,
  type Eip155ChainId,
  type EvmChainConfig,
} from "./chain";
import { parseRpcReferenceBlock } from "./rpcEvidence";

export type ChainSigningOperation =
  | "native-transfer"
  | "erc20-transfer"
  | "contract-call"
  | "wallet-call"
  | "fixed-earn";

export type ChainFeeModel =
  "eip1559" | "op-stack" | "nitro" | "bsc" | "polygon" | "avalanche";

export interface ChainSigningProfile {
  readonly id: Eip155ChainId;
  readonly name: string;
  readonly symbol: string;
  readonly testnet: boolean;
  readonly feeModel: ChainFeeModel;
  readonly minimumPriorityFeeWei?: string;
  readonly referenceBlock: string | null;
  readonly referenceHash: string | null;
  readonly operations: readonly ChainSigningOperation[];
  readonly signingProfileHash?: string;
  readonly revision?: number;
}

const bundled = new Map(
  profiles.map((profile) => [
    canonicalizeEip155ChainId(profile.id),
    Object.freeze({
      ...profile,
      id: canonicalizeEip155ChainId(profile.id),
      feeModel: profile.feeModel as ChainFeeModel,
      operations: Object.freeze(profile.operations as ChainSigningOperation[]),
    }),
  ]),
);

const imported = new Map<Eip155ChainId, ChainSigningProfile>();
const dynamicOperations: ReadonlySet<string> = new Set([
  "native-transfer",
  "erc20-transfer",
  "contract-call",
]);

/** Decodes native-verified public metadata. Native owns the trust decision. */
export function decodeNativeSigningProfile(
  value: unknown,
): ChainSigningProfile {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid native signing profile");
  }
  const fields = value as Record<string, unknown>;
  const id = canonicalizeEip155ChainId(fields.id);
  const {
    name,
    symbol,
    testnet,
    feeModel,
    referenceBlock,
    referenceHash,
    operations,
    signingProfileHash,
    revision,
  } = fields;
  if (
    bundled.has(id) ||
    typeof name !== "string" ||
    name.length === 0 ||
    name.length > 80 ||
    typeof symbol !== "string" ||
    symbol.length === 0 ||
    symbol.length > 16 ||
    typeof testnet !== "boolean" ||
    (feeModel !== "eip1559" &&
      feeModel !== "op-stack" &&
      feeModel !== "nitro") ||
    typeof referenceBlock !== "string" ||
    !/^0x(?:0|[1-9a-f][0-9a-f]{0,15})$/.test(referenceBlock) ||
    typeof referenceHash !== "string" ||
    !/^0x[0-9a-f]{64}$/.test(referenceHash) ||
    !Array.isArray(operations) ||
    operations.length === 0 ||
    operations.length > 3 ||
    new Set(operations).size !== operations.length ||
    operations.some((operation) => !dynamicOperations.has(operation)) ||
    typeof signingProfileHash !== "string" ||
    !/^0x[0-9a-f]{64}$/.test(signingProfileHash) ||
    typeof revision !== "number" ||
    !Number.isInteger(revision) ||
    revision < 1
  ) {
    throw new Error("Invalid native signing profile");
  }
  return Object.freeze({
    id,
    name,
    symbol,
    testnet,
    feeModel,
    referenceBlock,
    referenceHash,
    signingProfileHash,
    revision,
    operations: Object.freeze([...operations] as ChainSigningOperation[]),
  });
}

export function publishNativeSigningProfiles(
  profiles: readonly ChainSigningProfile[],
) {
  imported.clear();
  for (const profile of profiles) imported.set(profile.id, profile);
}

export function chainSigningProfile(
  chainId: unknown,
  operation?: ChainSigningOperation,
): ChainSigningProfile | undefined {
  const profile =
    bundled.get(chainId as Eip155ChainId) ??
    imported.get(chainId as Eip155ChainId);
  if (operation === undefined || profile?.operations.includes(operation)) {
    return profile;
  }
  return undefined;
}

export function signingProfileReference(
  profile: ChainSigningProfile | undefined,
) {
  return profile?.referenceBlock && profile.referenceHash
    ? parseRpcReferenceBlock(profile.referenceBlock, profile.referenceHash)
    : undefined;
}

export function signingChainMetadata(
  id: unknown,
  name: unknown,
  testnet: unknown,
  symbol: unknown,
  decimals: unknown,
  operation?: ChainSigningOperation,
  signingProfileHash?: unknown,
) {
  const profile = chainSigningProfile(id, operation);
  if (
    profile &&
    profile.name === name &&
    profile.testnet === testnet &&
    profile.symbol === symbol &&
    profile.signingProfileHash === signingProfileHash &&
    decimals === 18
  ) {
    return Object.freeze({
      id: profile.id,
      name: profile.name,
      testnet: profile.testnet,
      ...(profile.signingProfileHash === undefined
        ? {}
        : { signingProfileHash: profile.signingProfileHash }),
      currency: Object.freeze({
        symbol: profile.symbol,
        decimals: 18 as const,
      }),
    });
  }
  return undefined;
}

export function signingChainForConfig(
  chain: EvmChainConfig,
  operation: ChainSigningOperation,
) {
  return signingChainMetadata(
    chain.id,
    chain.name,
    chain.testnet,
    chain.nativeCurrency.symbol,
    chain.nativeCurrency.decimals,
    operation,
    chainSigningProfile(chain.id, operation)?.signingProfileHash,
  );
}

export function signingChainKeys(candidate: unknown): readonly string[] {
  const keys = ["id", "name", "testnet", "currency"];
  if (
    candidate &&
    typeof candidate === "object" &&
    Object.hasOwn(candidate, "signingProfileHash")
  ) {
    keys.push("signingProfileHash");
  }
  return keys;
}

export function matchesImportedSigningChain(
  chain: Readonly<Record<string, unknown>>,
  currency: Readonly<Record<string, unknown>>,
  operation: ChainSigningOperation,
): boolean {
  if (
    !Object.hasOwn(chain, "signingProfileHash") &&
    chainSigningProfile(chain.id)?.signingProfileHash === undefined
  ) {
    return true;
  }
  return (
    typeof chain.signingProfileHash === "string" &&
    signingChainMetadata(
      chain.id,
      chain.name,
      chain.testnet,
      currency.symbol,
      currency.decimals,
      operation,
      chain.signingProfileHash,
    ) !== undefined
  );
}

export function usesOpStackFees(chainId: string): boolean {
  return chainSigningProfile(chainId)?.feeModel === "op-stack";
}

export function signingPriorityFeeFloor(chainId: string | undefined): bigint {
  return BigInt(chainSigningProfile(chainId)?.minimumPriorityFeeWei ?? 0);
}

export function matchesSigningFeeModel(
  chainId: string,
  priority: bigint,
  nextBaseFee?: bigint,
): boolean {
  return (
    priority >= signingPriorityFeeFloor(chainId) &&
    (chainSigningProfile(chainId)?.feeModel !== "bsc" ||
      nextBaseFee === undefined ||
      nextBaseFee === 0n)
  );
}
