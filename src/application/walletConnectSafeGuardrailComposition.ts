import type { SQLiteDatabase } from "expo-sqlite";

import type { WalletConnectTransport } from "../adapters/walletConnect/client";
import { computeRpcConfigFingerprint } from "../adapters/rpc/router";
import { listCustomErc20Definitions } from "../adapters/sqlite/customErc20Definitions";
import { readEvmChainRegistry } from "../adapters/sqlite/chains";
import { createSqliteSessionGuardrailStore } from "../adapters/sqlite/sessionGuardrails";
import { createSqliteWalletConnectSafeGuardrailRevocationStore } from "../adapters/sqlite/walletConnectSafeGuardrailRevocation";
import { createSqliteWalletConnectSafePermissionStore } from "../adapters/sqlite/walletConnectSafePermissions";
import {
  createEvmChain,
  isCanonicalEip155ChainId,
  type Eip155ChainId,
  type EvmChainConfig,
} from "../domain/chain";
import { nativeAssetId } from "../domain/nativeAssetPrice";
import type { WalletConnectAddEthereumChainRequest } from "../domain/walletConnectSafeMethods";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
import { verifyAndSaveCustomChain } from "./chainRegistry";
import { getCustomErc20AdmissionService } from "./customErc20AdmissionRuntime";
import { createSessionGuardrailApplication } from "./sessionGuardrails";
import {
  createWalletConnectSafeGuardrailRuntime,
  type WalletConnectSafeGuardrailReviewPresenter,
} from "./walletConnectSafeGuardrailRuntime";
import { createWalletConnectSafeMethodsService } from "./walletConnectSafeMethods";

const ADDRESS = /^0x[0-9a-f]{40}$/u;
const DECIMAL_UINT256 = /^(?:0|[1-9][0-9]{0,77})$/u;

interface CachedAssetRow {
  readonly chain_id: string;
  readonly asset_id: string;
  readonly kind: "native" | "erc20";
  readonly base_units: string;
  readonly decimals: number;
  readonly config_fingerprint: string;
}

/**
 * The complete qualification-only composition for the safe WalletConnect
 * namespace. All reads are local or use an already-configured RPC result: the
 * request itself cannot turn dapp metadata into an RPC authority.
 */
export function createQualifiedWalletConnectSafetyRuntime(
  database: SQLiteDatabase,
  transport: WalletConnectTransport,
  presenter: WalletConnectSafeGuardrailReviewPresenter,
) {
  const nowSeconds = () => Math.floor(Date.now() / 1_000);
  const safeMethods = createWalletConnectSafeMethodsService({
    authority: {
      async reAdmit(context, options) {
        const admitted = await transport.reAdmitSafeMethod(context, options);
        if (!admitted || !admitted.chains.every(isCanonicalEip155ChainId)) {
          return undefined;
        }
        return Object.freeze({
          ...admitted,
          chains: admitted.chains as readonly Eip155ChainId[],
        });
      },
    },
    chains: {
      async findConfigured(chainId, options) {
        if (options.signal.aborted) throw new Error("cancelled");
        const registry = await readEvmChainRegistry(database);
        if (options.signal.aborted) throw new Error("cancelled");
        return registry.chains.find((chain) => chain.id === chainId);
      },
      async saveUserApprovedCustomChain(request, options) {
        if (options.signal.aborted) throw new Error("cancelled");
        const notificationOrigin = transport.currentChainRegistryCommitOrigin();
        if (!notificationOrigin) throw new Error("cancelled");
        const chain = customChainFromWalletConnectRequest(request);
        const saved = await verifyAndSaveCustomChain(
          database,
          nativeAuthorityCoordinator,
          chain,
          options.signal,
          notificationOrigin,
        );
        if (options.signal.aborted) throw new Error("cancelled");
        return saved;
      },
    },
    tokens: {
      async prepareUserReview({ chainId, address, signal }) {
        const review = await getCustomErc20AdmissionService(database).prepare(
          { chainId, contractAddress: address },
          { signal },
        );
        return Object.freeze({
          reviewId: review.reviewId,
          fingerprint: review.evidence.evidenceFingerprint,
          expiresAt: Math.floor(review.expiresAtMs / 1_000),
          chainId,
          address,
          state: "review-required" as const,
        });
      },
      async commitUserApprovedReview({ reviewId, fingerprint, signal }) {
        if (signal.aborted) throw new Error("cancelled");
        await getCustomErc20AdmissionService(database).admit({
          reviewId,
          evidenceFingerprint: fingerprint,
        });
        if (signal.aborted) throw new Error("cancelled");
      },
      cancelUserReview(reviewId) {
        getCustomErc20AdmissionService(database).cancel({ reviewId });
      },
      async listAccepted(chainIds, options) {
        if (options.signal.aborted) throw new Error("cancelled");
        const accepted = await listCustomErc20Definitions(database);
        if (options.signal.aborted) throw new Error("cancelled");
        const allowed = new Set(chainIds);
        return Object.freeze(
          accepted
            .filter((entry) =>
              allowed.has(entry.observation.definition.chainId),
            )
            .map((entry) =>
              Object.freeze({
                chainId: entry.observation.definition.chainId,
                address: entry.observation.definition.contractAddress,
              }),
            ),
        );
      },
    },
    permissions: createSqliteWalletConnectSafePermissionStore(
      database,
      nowSeconds,
    ),
    assets: {
      /** Passive bounded cache; this request never starts discovery or RPC. */
      async readKnownAssets({ account, chains, acceptedCustomTokens, signal }) {
        if (signal.aborted || !ADDRESS.test(account)) throw new Error("asset");
        const accepted = new Set(
          acceptedCustomTokens.map(
            ({ chainId, address }) => `${chainId}:${address.toLowerCase()}`,
          ),
        );
        const definitions = await listCustomErc20Definitions(database);
        if (signal.aborted) throw new Error("cancelled");
        const enabled = new Set(chains.map((chain) => chain.id));
        const rows = await database.getAllAsync<CachedAssetRow>(
          `SELECT chain_id, asset_id, kind, base_units, decimals, config_fingerprint
             FROM asset_balance_observations
            WHERE account_address = $accountAddress
            ORDER BY chain_id ASC, asset_id ASC
            LIMIT 129`,
          { $accountAddress: account },
        );
        if (signal.aborted || rows.length > 128) throw new Error("asset");
        const byIdentity = new Map(
          rows
            .filter(
              (row) =>
                (row.kind === "native" || row.kind === "erc20") &&
                DECIMAL_UINT256.test(row.base_units) &&
                Number.isInteger(row.decimals) &&
                row.decimals >= 0 &&
                row.decimals <= 255,
            )
            .map((row) => [`${row.chain_id}:${row.asset_id}`, row]),
        );
        const native = chains.flatMap((chain) => {
          const row = byIdentity.get(`${chain.id}:${nativeAssetId(chain.id)}`);
          if (
            !row ||
            row.kind !== "native" ||
            row.decimals !== chain.nativeCurrency.decimals ||
            row.config_fingerprint !== chainFingerprint(chain) ||
            !DECIMAL_UINT256.test(row.base_units)
          ) {
            return [];
          }
          return [
            Object.freeze({
              chainId: chain.id,
              address: "native" as const,
              type: "native" as const,
              balance:
                `0x${BigInt(row.base_units).toString(16)}` as `0x${string}`,
              metadata: Object.freeze({
                name: chain.nativeCurrency.name,
                symbol: chain.nativeCurrency.symbol,
                decimals: chain.nativeCurrency.decimals,
              }),
            }),
          ];
        });
        const erc20 = definitions
          .filter((entry) => {
            const definition = entry.observation.definition;
            return (
              enabled.has(definition.chainId) &&
              accepted.has(
                `${definition.chainId}:${definition.contractAddress.toLowerCase()}`,
              )
            );
          })
          .flatMap((entry) => {
            const definition = entry.observation.definition;
            const row = byIdentity.get(
              `${definition.chainId}:${definition.assetId}`,
            );
            const chain = chains.find(
              (candidate) => candidate.id === definition.chainId,
            );
            if (
              !row ||
              !chain ||
              row.kind !== "erc20" ||
              row.decimals !== definition.decimals ||
              row.config_fingerprint !== chainFingerprint(chain)
            ) {
              return [];
            }
            return [
              Object.freeze({
                chainId: definition.chainId,
                address: definition.contractAddress,
                type: "erc20" as const,
                balance:
                  `0x${BigInt(row.base_units).toString(16)}` as `0x${string}`,
                metadata: Object.freeze({
                  name: definition.name,
                  symbol: definition.symbol,
                  decimals: definition.decimals,
                }),
              }),
            ];
          });
        return Object.freeze([...native, ...erc20]);
      },
    },
    nowSeconds,
    randomBytes: async (length) => {
      const { getRandomBytesAsync } = await import("expo-crypto");
      return getRandomBytesAsync(length);
    },
  });
  const guardrails = createSessionGuardrailApplication({
    store: createSqliteSessionGuardrailStore(database),
    sessions: {
      async isActiveScope(scope) {
        const controller = new AbortController();
        const admitted = await transport.reAdmitSafeMethod(
          {
            topic: scope.topic,
            requestId: 0,
            chainId: scope.chainId,
            method: "wallet_getPermissions",
            expiresAt: nowSeconds() + 60,
          },
          { signal: controller.signal },
        );
        return admitted?.account.toLowerCase() === scope.account.toLowerCase();
      },
    },
    nowSeconds,
  });
  return createWalletConnectSafeGuardrailRuntime({
    safeMethods,
    guardrails,
    revocations:
      createSqliteWalletConnectSafeGuardrailRevocationStore(database),
    presenter,
  });
}

function customChainFromWalletConnectRequest(
  request: WalletConnectAddEthereumChainRequest,
) {
  return createEvmChain({
    id: request.chainId as Eip155ChainId,
    name: request.chainName,
    nativeCurrency: request.nativeCurrency,
    rpcEndpoints: request.rpcUrls.map((url, index) => ({
      id: `walletconnect-${index + 1}`,
      url,
      enabled: true,
    })),
    source: "custom",
    enabled: true,
    testnet: false,
    ...(request.blockExplorerUrls[0] === undefined
      ? {}
      : { explorer: request.blockExplorerUrls[0] }),
  });
}

function chainFingerprint(chain: EvmChainConfig) {
  return computeRpcConfigFingerprint({
    chainId: chain.id,
    endpoints: chain.rpcEndpoints,
  });
}
