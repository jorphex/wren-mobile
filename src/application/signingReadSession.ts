import { keccak256, toUtf8Bytes, Transaction } from "ethers";

import {
  computeRpcConfigFingerprint,
  RpcAdapterError,
  RpcRouter,
} from "../adapters/rpc/router";
import type { SigningRpcQualification } from "../adapters/sqlite/chains";
import { DEFAULT_EVM_CHAINS, type EvmChainConfig } from "../domain/chain";
import {
  chainSigningProfile,
  signingChainForConfig,
  signingProfileReference,
  type ChainSigningProfile,
} from "../domain/chainSigningProfiles";
import { deriveContractCallGasLimit } from "../domain/contractCallPreflight";
import { deriveEip1559FeeInput } from "../domain/nativeTransferPreflight";
import {
  anchoredStateSelector,
  parseRpcBlockAnchor,
  parseRpcQuantity,
  parseRpcTransactionSimulation,
} from "../domain/rpcEvidence";
import type {
  RpcPort,
  RpcReadSession,
  RpcReadSessionOptions,
} from "../ports/rpc";
import { quoteOpStackFees } from "./opStackFeeQuote";

function signingReadSessionOptions(
  profile: ChainSigningProfile | undefined,
  allowSimulationFallback: boolean,
): RpcReadSessionOptions {
  const referenceBlock = signingProfileReference(profile);
  return {
    ...(profile?.feeModel === "op-stack"
      ? { maxCalls: allowSimulationFallback ? 18 : 17 }
      : {}),
    ...(allowSimulationFallback && { allowSimulationFallback: true as const }),
    ...(referenceBlock ? { referenceBlock } : {}),
  };
}

export async function withSigningReadSession<Result>(
  rpc: RpcPort,
  methods: readonly string[],
  profile: ChainSigningProfile | undefined,
  read: (session: RpcReadSession) => Promise<Result>,
  allowSimulationFallback = false,
): Promise<Result> {
  const options = signingReadSessionOptions(profile, allowSimulationFallback);
  if (options.referenceBlock && rpc.runReadSession)
    return rpc.runReadSession(methods, options, read);
  const session = await rpc.openReadSession(methods, options);
  try {
    return await read(session);
  } finally {
    session.close();
  }
}

const CHECK_METHODS = [
  "eth_getBlockByNumber",
  "eth_getBalance",
  "eth_getTransactionCount",
  "eth_getCode",
  "eth_feeHistory",
  "eth_estimateGas",
  "eth_simulateV1",
  "eth_call",
];
const PROBE_SENDER = "0x0000000000000000000000000000000000000000";
const PROBE_RECIPIENT = "0x1234567890123456789012345678901234567890";

/** Read-only compatibility check for the exact RPC configuration. */
async function verifySigningRpc(
  chain: EvmChainConfig,
  profile: ChainSigningProfile,
  signal?: AbortSignal,
): Promise<boolean> {
  if (
    signal?.aborted ||
    chain.id !== profile.id ||
    chain.name !== profile.name ||
    chain.testnet !== profile.testnet ||
    chain.nativeCurrency.symbol !== profile.symbol ||
    chain.nativeCurrency.decimals !== 18 ||
    !profile.referenceBlock ||
    !profile.referenceHash
  )
    return false;
  const rpc = new RpcRouter({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
    timeoutMs: 4_000,
    readSessionTimeoutMs: 15_000,
  });
  const cancel = () => rpc.cancelPending();
  const allowFallback =
    profile.operations.length === 1 &&
    profile.operations[0] === "contract-call";
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    return await withSigningReadSession(
      rpc,
      CHECK_METHODS,
      profile,
      async (session) => {
        const block = await session.request("eth_getBlockByNumber", [
          "latest",
          false,
        ]);
        const anchor = parseRpcBlockAnchor(block);
        const { baseFeePerGas, gasLimit } = block as Record<string, unknown>;
        const selector = anchoredStateSelector(anchor.hash);
        for (const at of [selector, "pending"] as const) {
          parseRpcQuantity(
            await session.request("eth_getBalance", [PROBE_SENDER, at]),
          );
          parseRpcQuantity(
            await session.request("eth_getTransactionCount", [
              PROBE_SENDER,
              at,
            ]),
          );
        }
        const code = await session.request("eth_getCode", [
          PROBE_RECIPIENT,
          selector,
        ]);
        if (code !== "0x") return false;
        if (profile.operations.includes("erc20-transfer")) {
          const balanceCall = {
            to: PROBE_RECIPIENT,
            data: `0x70a08231${"0".repeat(64)}`,
          };
          for (const at of [selector, "pending"] as const) {
            if ((await session.request("eth_call", [balanceCall, at])) !== "0x")
              return false;
          }
        }
        const fee = deriveEip1559FeeInput(
          await session.request("eth_feeHistory", [
            "0x14",
            anchor.numberText,
            [10, 60],
          ]),
          anchor.numberText,
          baseFeePerGas,
          chain.id,
        );
        const transfer = {
          from: PROBE_SENDER,
          to: PROBE_RECIPIENT,
          input: "0x",
          value: "0x0",
          type: "0x2",
          accessList: [],
        };
        const estimate = parseRpcQuantity(
          await session.request("eth_estimateGas", [
            transfer,
            anchor.numberText,
          ]),
        );
        const limit = deriveContractCallGasLimit(
          estimate,
          parseRpcQuantity(gasLimit),
        );
        const call = {
          ...transfer,
          nonce: "0x0",
          gas: `0x${limit.toString(16)}`,
          maxFeePerGas: fee.maxFeePerGas,
          maxPriorityFeePerGas: fee.maxPriorityFeePerGas,
        };
        let result: unknown;
        let anchoredCall = false;
        try {
          result = await session.request("eth_simulateV1", [
            {
              blockStateCalls: [
                {
                  stateOverrides: {
                    [PROBE_SENDER]: {
                      balance: "0xde0b6b3a7640000",
                      nonce: "0x0",
                    },
                  },
                  calls: [call],
                },
              ],
              validation: true,
            },
            anchor.hash,
          ]);
        } catch (error) {
          if (
            !(error instanceof RpcAdapterError) ||
            error.code !== "method-unsupported" ||
            !allowFallback ||
            signal?.aborted
          )
            throw error;
          anchoredCall = true;
          if ((await session.request("eth_call", [call, selector])) !== "0x")
            return false;
        }
        if (!anchoredCall) {
          const simulation = parseRpcTransactionSimulation(result);
          const used = BigInt(simulation.gasUsed);
          if (
            BigInt(simulation.blockNumber) !== anchor.number + 1n ||
            simulation.parentHash !== anchor.hash ||
            used === 0n ||
            used > limit
          )
            return false;
        }
        if (profile.feeModel === "op-stack") {
          const unsigned = Transaction.from({
            type: 2,
            chainId: BigInt(chain.id.slice(7)),
            to: PROBE_RECIPIENT,
            gasLimit: limit,
            maxFeePerGas: BigInt(fee.maxFeePerGas),
            maxPriorityFeePerGas: BigInt(fee.maxPriorityFeePerGas),
          }).unsignedSerialized as `0x02${string}`;
          await quoteOpStackFees(
            (method, params) => session.request(method, params),
            anchor.hash,
            unsigned,
          );
        }
        const finalAnchor = parseRpcBlockAnchor(
          await session.request("eth_getBlockByNumber", [
            anchor.numberText,
            false,
          ]),
        );
        return (
          !signal?.aborted &&
          finalAnchor.number === anchor.number &&
          finalAnchor.hash === anchor.hash
        );
      },
      allowFallback,
    );
  } catch {
    return false;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

function qualificationFor(
  chain: EvmChainConfig,
  profile: ChainSigningProfile,
): SigningRpcQualification {
  return {
    chainId: chain.id,
    configFingerprint: computeRpcConfigFingerprint({
      chainId: chain.id,
      endpoints: chain.rpcEndpoints,
    }),
    profileFingerprint: keccak256(
      toUtf8Bytes(JSON.stringify(["wren.signing-rpc.v2", profile])),
    ),
  };
}

export async function qualifySigningRpc(
  chain: EvmChainConfig,
  profile: ChainSigningProfile,
  signal?: AbortSignal,
): Promise<SigningRpcQualification | undefined> {
  return (await verifySigningRpc(chain, profile, signal))
    ? qualificationFor(chain, profile)
    : undefined;
}

/** Grants use saved compatibility. Each live request still checks its exact RPC evidence. */
export function walletConnectSigningChains(
  chains: readonly EvmChainConfig[],
  qualifications: readonly SigningRpcQualification[],
) {
  return Object.freeze(
    chains
      .filter((chain) => {
        const profile = chainSigningProfile(chain.id);
        if (
          !chain.enabled ||
          !profile ||
          !signingChainForConfig(chain, "contract-call")
        )
          return false;
        const proof = qualificationFor(chain, profile);
        const shipped =
          chain.source === "builtin" &&
          DEFAULT_EVM_CHAINS.find(({ id }) => id === chain.id);
        return (
          (shipped &&
            qualificationFor(shipped, profile).configFingerprint ===
              proof.configFingerprint) ||
          qualifications.some(
            (saved) =>
              saved.chainId === proof.chainId &&
              saved.configFingerprint === proof.configFingerprint &&
              saved.profileFingerprint === proof.profileFingerprint,
          )
        );
      })
      .map(({ id }) => id),
  );
}
