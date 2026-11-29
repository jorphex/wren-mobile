import type { SQLiteDatabase } from "expo-sqlite";

import {
  canonicalizeEip155ChainId,
  createEvmChain,
  isRetiredBuiltInChain,
  type Eip155ChainId,
  type EvmChainConfig,
} from "../../domain/chain";

interface ChainRow {
  readonly id: string;
  readonly name: string;
  readonly native_currency_name: string;
  readonly native_currency_symbol: string;
  readonly native_currency_decimals: number;
  readonly explorer_url: string | null;
  readonly source: string;
  readonly enabled: number;
  readonly testnet: number;
}

interface EndpointRow {
  readonly chain_id: string;
  readonly endpoint_id: string;
  readonly position: number;
  readonly url: string;
  readonly enabled: number;
}

interface SelectedChainRow {
  readonly singleton: number;
  readonly selected_chain_id: string;
}

export interface SigningRpcQualification {
  readonly chainId: Eip155ChainId;
  readonly configFingerprint: string;
  readonly profileFingerprint: string;
}

function signingRpcQualification(
  chainId: string,
  configFingerprint: string,
  profileFingerprint: string,
): SigningRpcQualification {
  if (
    !/^0x[0-9a-f]{64}$/.test(configFingerprint) ||
    !/^0x[0-9a-f]{64}$/.test(profileFingerprint)
  )
    throw new Error("Invalid RPC signing qualification");
  return Object.freeze({
    chainId: canonicalizeEip155ChainId(chainId),
    configFingerprint,
    profileFingerprint,
  });
}

export async function readSigningRpcQualifications(database: SQLiteDatabase) {
  const rows = await database.getAllAsync<{
    chain_id: string;
    config_fingerprint: string;
    profile_fingerprint: string;
  }>(
    "SELECT chain_id, config_fingerprint, profile_fingerprint FROM signing_rpc_qualifications",
  );
  return rows.map(({ chain_id, config_fingerprint, profile_fingerprint }) =>
    signingRpcQualification(chain_id, config_fingerprint, profile_fingerprint),
  );
}

export async function recordSigningRpcQualification(
  database: SQLiteDatabase,
  proof: SigningRpcQualification,
): Promise<void> {
  const canonical = signingRpcQualification(
    proof.chainId,
    proof.configFingerprint,
    proof.profileFingerprint,
  );
  await database.runAsync(
    `INSERT INTO signing_rpc_qualifications VALUES ($chainId, $configFingerprint, $profileFingerprint)
     ON CONFLICT(chain_id) DO UPDATE SET config_fingerprint = excluded.config_fingerprint,
       profile_fingerprint = excluded.profile_fingerprint`,
    {
      $chainId: canonical.chainId,
      $configFingerprint: canonical.configFingerprint,
      $profileFingerprint: canonical.profileFingerprint,
    },
  );
}

/** Decodes persisted public configuration through the domain's strict constructor. */
export function decodeEvmChainConfigRow(
  row: ChainRow,
  endpoints: readonly EndpointRow[],
): EvmChainConfig {
  if (row.enabled !== 0 && row.enabled !== 1) {
    throw new Error("Invalid persisted chain enabled flag");
  }
  if (row.testnet !== 0 && row.testnet !== 1) {
    throw new Error("Invalid persisted chain testnet flag");
  }
  if (endpoints.length === 0 || endpoints.length > 5) {
    throw new Error("Invalid persisted RPC endpoint count");
  }

  return createEvmChain({
    id: row.id,
    name: row.name,
    nativeCurrency: {
      name: row.native_currency_name,
      symbol: row.native_currency_symbol,
      decimals: row.native_currency_decimals,
    },
    ...(row.explorer_url === null ? {} : { explorer: row.explorer_url }),
    rpcEndpoints: endpoints.map((endpoint, position) => {
      if (
        endpoint.chain_id !== row.id ||
        endpoint.position !== position ||
        (endpoint.enabled !== 0 && endpoint.enabled !== 1)
      ) {
        throw new Error("Invalid persisted RPC endpoint ordering");
      }
      return {
        id: endpoint.endpoint_id,
        url: endpoint.url,
        enabled: endpoint.enabled === 1,
      };
    }),
    source: row.source as EvmChainConfig["source"],
    enabled: row.enabled === 1,
    testnet: row.testnet === 1,
  });
}

export async function listEvmChainConfigs(
  database: SQLiteDatabase,
): Promise<readonly EvmChainConfig[]> {
  let configs: readonly EvmChainConfig[] | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    configs = await listEvmChainConfigsInTransaction(transaction);
  });
  if (!configs) throw new Error("Unable to read persisted chain configuration");
  return configs;
}

async function listEvmChainConfigsInTransaction(
  database: SQLiteDatabase,
): Promise<readonly EvmChainConfig[]> {
  const chainRows = await database.getAllAsync<ChainRow>(
    `SELECT id, name, native_currency_name, native_currency_symbol,
              native_currency_decimals, explorer_url, source, enabled, testnet
       FROM chains ORDER BY id ASC`,
  );
  const endpointRows = await database.getAllAsync<EndpointRow>(
    `SELECT chain_id, endpoint_id, position, url, enabled
     FROM rpc_endpoints ORDER BY chain_id ASC, position ASC`,
  );

  const byChainId = new Map<string, EndpointRow[]>();
  for (const endpoint of endpointRows) {
    const endpoints = byChainId.get(endpoint.chain_id) ?? [];
    endpoints.push(endpoint);
    byChainId.set(endpoint.chain_id, endpoints);
  }
  const configs = chainRows.map((row) =>
    decodeEvmChainConfigRow(row, byChainId.get(row.id) ?? []),
  );
  if (configs.length !== byChainId.size) {
    throw new Error("Persisted RPC endpoint references an unknown chain");
  }
  return Object.freeze(configs);
}

export const listEvmChains = listEvmChainConfigs;

export async function readSelectedEvmChainConfig(
  database: SQLiteDatabase,
): Promise<EvmChainConfig> {
  let selected: EvmChainConfig | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const settings = await transaction.getAllAsync<SelectedChainRow>(
      "SELECT singleton, selected_chain_id FROM wallet_settings",
    );
    if (settings.length !== 1 || settings[0]?.singleton !== 1) {
      throw new Error("Selected chain setting is missing or corrupt");
    }
    selected = await readEvmChainConfigById(
      transaction,
      canonicalizeEip155ChainId(settings[0].selected_chain_id),
    );
    if (!selected.enabled || isRetiredBuiltInChain(selected)) {
      throw new Error("Selected chain is disabled");
    }
  });
  if (!selected) throw new Error("Selected chain is missing");
  return selected;
}

export const readSelectedEvmChain = readSelectedEvmChainConfig;

/** Reads one internally consistent, validated chain registry snapshot. */
export async function readEvmChainRegistry(database: SQLiteDatabase): Promise<
  Readonly<{
    readonly chains: readonly EvmChainConfig[];
    readonly selected: EvmChainConfig;
  }>
> {
  let snapshot:
    | Readonly<{
        readonly chains: readonly EvmChainConfig[];
        readonly selected: EvmChainConfig;
      }>
    | undefined;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    snapshot = await readEvmChainRegistryInTransaction(transaction);
  });
  if (!snapshot) throw new Error("Unable to read persisted chain registry");
  return snapshot;
}

/** Reads one validated registry through an already-exclusive transaction. */
export async function readEvmChainRegistryInTransaction(
  database: SQLiteDatabase,
): Promise<
  Readonly<{
    readonly chains: readonly EvmChainConfig[];
    readonly selected: EvmChainConfig;
  }>
> {
  const chains = Object.freeze(
    (await listEvmChainConfigsInTransaction(database)).filter(
      (chain) => !isRetiredBuiltInChain(chain),
    ),
  );
  const settings = await database.getAllAsync<SelectedChainRow>(
    "SELECT singleton, selected_chain_id FROM wallet_settings",
  );
  if (settings.length !== 1 || settings[0]?.singleton !== 1) {
    throw new Error("Selected chain setting is missing or corrupt");
  }
  const selectedId = canonicalizeEip155ChainId(settings[0].selected_chain_id);
  const selected = chains.find((chain) => chain.id === selectedId);
  if (!selected || !selected.enabled) {
    throw new Error("Selected chain is missing or disabled");
  }
  return Object.freeze({ chains, selected });
}

/** Replaces one chain's public configuration and endpoint ordering atomically. */
export async function saveEvmChainConfig(
  database: SQLiteDatabase,
  config: EvmChainConfig,
  options?: Readonly<{
    beforeCreate?: (chainId: Eip155ChainId) => Promise<void>;
    qualification?: SigningRpcQualification;
  }>,
): Promise<EvmChainConfig> {
  const canonical = revalidateConfig(config);
  if (isRetiredBuiltInChain(canonical)) {
    throw new Error("Cannot edit a retired built-in chain");
  }
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const existing = await transaction.getFirstAsync<{
      readonly source: string;
    }>("SELECT source FROM chains WHERE id = $id", { $id: canonical.id });
    if (existing && existing.source !== canonical.source) {
      throw new Error("Cannot change a persisted chain source");
    }
    if (!existing && canonical.source === "builtin") {
      throw new Error("Only migration defaults may create built-in chains");
    }

    const settings = await transaction.getAllAsync<SelectedChainRow>(
      "SELECT singleton, selected_chain_id FROM wallet_settings",
    );
    if (settings.length !== 1 || settings[0]?.singleton !== 1) {
      throw new Error("Selected chain setting is missing or corrupt");
    }
    if (settings[0].selected_chain_id === canonical.id && !canonical.enabled) {
      throw new Error("Selected chain must remain enabled");
    }
    if (!canonical.enabled) {
      const enabledElsewhere = await transaction.getFirstAsync<{
        readonly count: number;
      }>(
        "SELECT count(*) AS count FROM chains WHERE enabled = 1 AND id <> $id",
        { $id: canonical.id },
      );
      if ((enabledElsewhere?.count ?? 0) === 0) {
        throw new Error("At least one chain must remain enabled");
      }
    }

    if (!existing) await options?.beforeCreate?.(canonical.id);
    await transaction.runAsync(
      `INSERT INTO chains (
         id, name, native_currency_name, native_currency_symbol,
         native_currency_decimals, explorer_url, source, enabled, testnet
       ) VALUES (
         $id, $name, $nativeCurrencyName, $nativeCurrencySymbol,
         $nativeCurrencyDecimals, $explorerUrl, $source, $enabled, $testnet
       ) ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         native_currency_name = excluded.native_currency_name,
         native_currency_symbol = excluded.native_currency_symbol,
         native_currency_decimals = excluded.native_currency_decimals,
         explorer_url = excluded.explorer_url,
         source = excluded.source,
         enabled = excluded.enabled,
         testnet = excluded.testnet`,
      chainParameters(canonical),
    );
    await transaction.runAsync(
      "DELETE FROM rpc_endpoints WHERE chain_id = $chainId",
      { $chainId: canonical.id },
    );
    for (const [position, endpoint] of canonical.rpcEndpoints.entries()) {
      await transaction.runAsync(
        `INSERT INTO rpc_endpoints (chain_id, endpoint_id, position, url, enabled)
         VALUES ($chainId, $endpointId, $position, $url, $enabled)`,
        {
          $chainId: canonical.id,
          $endpointId: endpoint.id,
          $position: position,
          $url: endpoint.url,
          $enabled: endpoint.enabled ? 1 : 0,
        },
      );
    }
    if (options?.qualification) {
      if (options.qualification.chainId !== canonical.id)
        throw new Error("RPC signing qualification belongs to another chain");
      await recordSigningRpcQualification(transaction, options.qualification);
    }
  });
  return canonical;
}

export const saveEvmChain = saveEvmChainConfig;

/** Reports whether the committed selection changed the chain ID. */
export async function setSelectedEvmChain(
  database: SQLiteDatabase,
  candidate: string,
  beforeCommit?: () => void,
): Promise<boolean> {
  const id = canonicalizeEip155ChainId(candidate);
  let changed = false;
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const chain = await transaction.getFirstAsync<{ readonly enabled: number }>(
      "SELECT enabled FROM chains WHERE id = $id",
      { $id: id },
    );
    const target = await readEvmChainConfigById(transaction, id);
    if (
      !chain ||
      chain.enabled !== 1 ||
      !target.enabled ||
      isRetiredBuiltInChain(target)
    ) {
      throw new Error("Selected chain must exist and be enabled");
    }
    const result = await transaction.runAsync(
      `UPDATE wallet_settings SET selected_chain_id = $id
       WHERE singleton = 1 AND selected_chain_id <> $id`,
      { $id: id },
    );
    changed = result.changes === 1;
    if (!changed) {
      const current = await transaction.getFirstAsync<SelectedChainRow>(
        "SELECT singleton, selected_chain_id FROM wallet_settings WHERE singleton = 1",
      );
      if (current?.selected_chain_id !== id) {
        throw new Error("Selected chain setting is missing or corrupt");
      }
    }
    beforeCommit?.();
  });
  return changed;
}

export async function setEvmChainEnabled(
  database: SQLiteDatabase,
  candidate: string,
  enabled: boolean,
): Promise<void> {
  const id = canonicalizeEip155ChainId(candidate);
  if (typeof enabled !== "boolean")
    throw new Error("Invalid chain enabled flag");
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const chain = await transaction.getFirstAsync<{
      readonly enabled: number;
      readonly source: EvmChainConfig["source"];
    }>("SELECT enabled, source FROM chains WHERE id = $id", { $id: id });
    if (!chain || (chain.enabled !== 0 && chain.enabled !== 1)) {
      throw new Error("Persisted chain is missing or corrupt");
    }
    if (isRetiredBuiltInChain({ id, source: chain.source })) {
      throw new Error("Cannot change a retired built-in chain");
    }
    if (!enabled) {
      const selectedRows = await transaction.getAllAsync<SelectedChainRow>(
        "SELECT singleton, selected_chain_id FROM wallet_settings",
      );
      if (selectedRows.length !== 1 || selectedRows[0]?.singleton !== 1) {
        throw new Error("Selected chain setting is missing or corrupt");
      }
      const selected = selectedRows[0];
      if (selected.selected_chain_id === id) {
        const fallback = await transaction.getFirstAsync<{
          readonly id: string;
        }>(
          `SELECT id FROM chains
           WHERE enabled = 1 AND id <> $id
           ORDER BY CASE WHEN id = 'eip155:1' THEN 0 ELSE 1 END, rowid ASC
           LIMIT 1`,
          { $id: id },
        );
        if (!fallback)
          throw new Error("At least one chain must remain enabled");
        await readEvmChainConfigById(transaction, fallback.id as Eip155ChainId);
        const selectedResult = await transaction.runAsync(
          "UPDATE wallet_settings SET selected_chain_id = $fallbackId WHERE singleton = 1",
          { $fallbackId: fallback.id },
        );
        if (selectedResult.changes !== 1) {
          throw new Error("Selected chain setting is missing or corrupt");
        }
      }
      const enabledChains = await transaction.getFirstAsync<{
        readonly count: number;
      }>("SELECT count(*) AS count FROM chains WHERE enabled = 1");
      if (chain.enabled === 1 && (enabledChains?.count ?? 0) <= 1) {
        throw new Error("At least one chain must remain enabled");
      }
    }
    await transaction.runAsync(
      "UPDATE chains SET enabled = $enabled WHERE id = $id",
      {
        $id: id,
        $enabled: enabled ? 1 : 0,
      },
    );
  });
}

export async function deleteCustomEvmChain(
  database: SQLiteDatabase,
  candidate: string,
): Promise<void> {
  const id = canonicalizeEip155ChainId(candidate);
  if (id === "eip155:1") throw new Error("Mainnet cannot be deleted");
  await database.withExclusiveTransactionAsync(async (transaction) => {
    const chain = await transaction.getFirstAsync<{
      readonly source: string;
      readonly enabled: number;
    }>("SELECT source, enabled FROM chains WHERE id = $id", { $id: id });
    if (!chain) throw new Error("Chain does not exist");
    if (chain.source !== "custom")
      throw new Error("Built-in chains cannot be deleted");
    const selected = await transaction.getFirstAsync<SelectedChainRow>(
      "SELECT singleton, selected_chain_id FROM wallet_settings WHERE singleton = 1",
    );
    if (!selected || selected.singleton !== 1) {
      throw new Error("Selected chain setting is missing or corrupt");
    }
    if (selected.selected_chain_id === id) {
      throw new Error("Selected chain cannot be deleted");
    }
    if (chain.enabled === 1) {
      const enabledElsewhere = await transaction.getFirstAsync<{
        readonly count: number;
      }>(
        "SELECT count(*) AS count FROM chains WHERE enabled = 1 AND id <> $id",
        { $id: id },
      );
      if ((enabledElsewhere?.count ?? 0) === 0) {
        throw new Error("At least one chain must remain enabled");
      }
    }
    const result = await transaction.runAsync(
      "DELETE FROM chains WHERE id = $id",
      {
        $id: id,
      },
    );
    if (result.changes !== 1) throw new Error("Chain delete failed");
  });
}

function revalidateConfig(config: EvmChainConfig): EvmChainConfig {
  return createEvmChain({
    id: config.id,
    name: config.name,
    nativeCurrency: config.nativeCurrency,
    ...(config.explorer === undefined ? {} : { explorer: config.explorer }),
    rpcEndpoints: config.rpcEndpoints,
    source: config.source,
    enabled: config.enabled,
    testnet: config.testnet,
  });
}

function chainParameters(config: EvmChainConfig) {
  return {
    $id: config.id,
    $name: config.name,
    $nativeCurrencyName: config.nativeCurrency.name,
    $nativeCurrencySymbol: config.nativeCurrency.symbol,
    $nativeCurrencyDecimals: config.nativeCurrency.decimals,
    $explorerUrl: config.explorer ?? null,
    $source: config.source,
    $enabled: config.enabled ? 1 : 0,
    $testnet: config.testnet ? 1 : 0,
  };
}

async function readEvmChainConfigById(
  database: SQLiteDatabase,
  id: Eip155ChainId,
): Promise<EvmChainConfig> {
  const row = await database.getFirstAsync<ChainRow>(
    `SELECT id, name, native_currency_name, native_currency_symbol,
            native_currency_decimals, explorer_url, source, enabled, testnet
     FROM chains WHERE id = $id`,
    { $id: id },
  );
  if (!row) throw new Error("Persisted chain is missing");
  const endpoints = await database.getAllAsync<EndpointRow>(
    `SELECT chain_id, endpoint_id, position, url, enabled
     FROM rpc_endpoints WHERE chain_id = $id ORDER BY position ASC`,
    { $id: id },
  );
  return decodeEvmChainConfigRow(row, endpoints);
}

export type { Eip155ChainId };
