import type { SQLiteDatabase } from "expo-sqlite";
import { ensNormalize, getAddress, id, namehash } from "ethers";

import { RpcRouter } from "../adapters/rpc/router";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import type { RpcPort } from "../ports/rpc";

const ENS_REGISTRY = "0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const RESOLVER_SELECTOR = id("resolver(bytes32)").slice(0, 10);
const ADDRESS_SELECTOR = id("addr(bytes32)").slice(0, 10);

export interface EnsResolutionObservation {
  readonly name: string;
  readonly address: string;
  readonly chainId: "eip155:1";
  readonly configFingerprint: string;
  readonly observedAt: number;
  readonly trust: "onchain-forward-resolution";
}

export async function resolveEnsName(
  database: SQLiteDatabase,
  candidate: string,
  signal?: AbortSignal,
): Promise<EnsResolutionObservation> {
  const mainnet = (await readEvmChainRegistry(database)).chains.find(
    ({ id }) => id === "eip155:1",
  );
  if (!mainnet) throw new Error("Ethereum configuration is unavailable");
  const router = new RpcRouter({
    chainId: mainnet.id,
    endpoints: mainnet.rpcEndpoints,
    timeoutMs: 5_000,
    readSessionTimeoutMs: 8_000,
  });
  const cancel = () => router.cancelPending();
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await resolveEnsNameThroughRpc(
      candidate,
      router,
      router.getConfigFingerprint(),
      Date.now(),
    );
  } finally {
    signal?.removeEventListener("abort", cancel);
    router.cancelPending();
  }
}

export async function resolveEnsNameThroughRpc(
  candidate: string,
  rpc: Pick<RpcPort, "openReadSession">,
  configFingerprint: string,
  observedAt: number,
): Promise<EnsResolutionObservation> {
  if (typeof candidate !== "string" || candidate.length > 255) {
    throw new Error("Invalid ENS name");
  }
  const name = ensNormalize(candidate.trim());
  if (!name.includes(".") || Array.from(name).length > 255) {
    throw new Error("Invalid ENS name");
  }
  if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
    throw new Error("Invalid ENS observation time");
  }
  const node = namehash(name);
  const session = await rpc.openReadSession(["eth_call"]);
  try {
    const resolverWord = await session.request("eth_call", [
      { to: ENS_REGISTRY, data: `${RESOLVER_SELECTOR}${node.slice(2)}` },
      "latest",
    ]);
    const resolver = decodeAddressWord(resolverWord);
    const addressWord = await session.request("eth_call", [
      { to: resolver, data: `${ADDRESS_SELECTOR}${node.slice(2)}` },
      "latest",
    ]);
    const address = decodeAddressWord(addressWord);
    return Object.freeze({
      name,
      address,
      chainId: "eip155:1",
      configFingerprint,
      observedAt,
      trust: "onchain-forward-resolution",
    });
  } finally {
    session.close();
  }
}

function decodeAddressWord(candidate: unknown): string {
  if (typeof candidate !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(candidate)) {
    throw new Error("ENS address response is invalid");
  }
  const address = getAddress(`0x${candidate.slice(-40)}`);
  if (address === ZERO_ADDRESS) throw new Error("ENS name has no address");
  return address;
}
