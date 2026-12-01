import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { AppState, Keyboard, StyleSheet, Text, View } from "react-native";

import { subscribeToAccountRegistry } from "../../src/application/accountRegistryEvents";
import { readAssetPortfolioAuthority } from "../../src/application/assetPortfolio";
import { subscribeToAssetPortfolioRegistry } from "../../src/application/assetPortfolioRegistryEvents";
import {
  readChainRegistry,
  subscribeToChainRegistry,
} from "../../src/application/chainRegistry";
import {
  HELD_TOKEN_PAGE_SIZE,
  checkHeldTokenPage,
  readHeldTokenDiscoveryScope,
} from "../../src/application/heldTokenDiscovery";
import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { WrenButton } from "../../src/components/WrenButton";
import { WrenInput } from "../../src/components/WrenInput";
import { WrenListRow } from "../../src/components/WrenListRow";
import { WrenScreen } from "../../src/components/WrenScreen";
import {
  WrenSelectionGroup,
  WrenSelectionOption,
} from "../../src/components/WrenSelection";
import { WrenSheet } from "../../src/components/WrenSheet";
import { WrenFilmFrame } from "../../src/components/WrenSurface";
import { useSingleNavigation } from "../../src/components/useSingleNavigation";
import { networkPresentationName } from "../../src/design/networkPresentation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../../src/design/wren";
import type { EvmChainConfig } from "../../src/domain/chain";

type Scope = Awaited<ReturnType<typeof readHeldTokenDiscoveryScope>>;
type Page = Awaited<ReturnType<typeof checkHeldTokenPage>>;

export default function FindHeldTokensScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const { chainId } = useLocalSearchParams<{ chainId?: string }>();
  const [scope, setScope] = useState<Scope>();
  const [chains, setChains] = useState<readonly EvmChainConfig[]>([]);
  const [networkPickerOpen, setNetworkPickerOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState<{ offset: number; result: Page }>();
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const focused = useRef(false);
  const generation = useRef(0);
  const activeCheck = useRef<AbortController | undefined>(undefined);

  const invalidate = useCallback(() => {
    generation.current += 1;
    activeCheck.current?.abort();
    activeCheck.current = undefined;
    setChecking(false);
    setLoading(true);
    setScope(undefined);
    setPage(undefined);
    setError(undefined);
    setNetworkPickerOpen(false);
  }, []);

  const load = useCallback(async () => {
    invalidate();
    if (!focused.current || AppState.currentState !== "active") return;
    const request = generation.current;
    try {
      const registry = await readChainRegistry(database);
      const available = registry.chains.filter(({ enabled }) => enabled);
      const chain =
        available.find(({ id }) => id === chainId) ?? registry.selected;
      const nextScope = await readHeldTokenDiscoveryScope(database, chain.id);
      if (request !== generation.current) return;
      setChains(available);
      setScope(nextScope);
    } catch {
      if (request === generation.current)
        setError("Token candidates could not be loaded.");
    } finally {
      if (request === generation.current) setLoading(false);
    }
  }, [chainId, database, invalidate]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      const refresh = () => void load();
      const subscriptions = [
        subscribeToAccountRegistry(refresh),
        subscribeToChainRegistry(refresh),
        subscribeToAssetPortfolioRegistry(refresh),
      ];
      const appState = AppState.addEventListener("change", (state) => {
        if (state === "active") void load();
        else invalidate();
      });
      return () => {
        focused.current = false;
        invalidate();
        for (const unsubscribe of subscriptions) unsubscribe();
        appState.remove();
      };
    }, [invalidate, load]),
  );

  const candidates = useMemo(() => {
    if (!scope) return [];
    const words = query.normalize("NFKC").trim().toLowerCase().split(/\s+/u);
    return scope.candidates.filter(({ contractAddress, catalogLabel }) => {
      const label = catalogLabel
        ? `${catalogLabel.name} ${catalogLabel.symbol}`
        : "";
      const haystack = `${label} ${contractAddress}`.toLowerCase();
      return words.every((word) => haystack.includes(word));
    });
  }, [query, scope]);

  const check = async (offset: number) => {
    if (
      !scope ||
      !focused.current ||
      AppState.currentState !== "active" ||
      activeCheck.current
    )
      return;
    Keyboard.dismiss();
    const request = generation.current;
    const controller = new AbortController();
    activeCheck.current = controller;
    setChecking(true);
    setError(undefined);
    try {
      const batch = candidates.slice(offset, offset + HELD_TOKEN_PAGE_SIZE);
      const result = await checkHeldTokenPage(
        scope.authority,
        batch,
        controller.signal,
      );
      if (request !== generation.current) return;
      const latest = await readAssetPortfolioAuthority(
        database,
        scope.authority.chain.id,
      );
      if (request !== generation.current) return;
      if (latest.identity !== scope.authority.identity) {
        void load();
        return;
      }
      setPage({ offset, result });
    } catch {
      if (request === generation.current) {
        setPage({ offset, result: { held: [], checked: 0 } });
        setError("Could not check balances through the configured RPC.");
      }
    } finally {
      if (request === generation.current) {
        activeCheck.current = undefined;
        setChecking(false);
      }
    }
  };

  const chain = scope?.authority.chain;
  const account = scope?.authority.account;
  const pageSize = page
    ? Math.min(candidates.length - page.offset, HELD_TOKEN_PAGE_SIZE)
    : 0;
  const nextOffset = page ? page.offset + pageSize : 0;

  return (
    <WrenScreen
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/assets")
      }
      title="Find held tokens"
      subtitle="Check bundled candidates and retained incoming tokens for this account."
    >
      {chain ? (
        <WrenListRow
          accessibilityLabel={`Network, ${networkPresentationName(chain.id, chain.name)}`}
          disabled={checking}
          onPress={() => {
            Keyboard.dismiss();
            setNetworkPickerOpen(true);
          }}
          title={networkPresentationName(chain.id, chain.name)}
          subtitle="Network"
        />
      ) : null}
      {scope?.incomingUnavailable ? (
        <Text style={styles.copy}>
          Incoming token history is unavailable. Bundled candidates are still
          available.
        </Text>
      ) : null}
      {loading ? (
        <Text accessibilityLiveRegion="polite" style={styles.copy}>
          Loading token candidates…
        </Text>
      ) : error && !scope ? (
        <View style={styles.group}>
          <Text accessibilityRole="alert" style={styles.copy}>
            {error}
          </Text>
          <WrenButton label="Try again" onPress={() => void load()} />
        </View>
      ) : !account ? (
        <Text style={styles.copy}>
          Select an account to check token balances.
        </Text>
      ) : scope?.candidates.length === 0 ? (
        <Text style={styles.copy}>
          There are no untracked candidates for this account on this network.
        </Text>
      ) : (
        <View style={styles.group}>
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            editable={!checking}
            label="Filter candidates"
            maxLength={128}
            onChangeText={(value) => {
              if (activeCheck.current) return;
              setQuery(value);
              setPage(undefined);
              setError(undefined);
            }}
            placeholder="Name, symbol or contract"
            value={query}
          />
          <Text accessibilityLiveRegion="polite" style={styles.copy}>
            {checking
              ? "Checking balances…"
              : page
                ? `Candidates ${page.offset + 1}–${nextOffset} of ${candidates.length} · ${page.result.checked} checked`
                : `${candidates.length} ${candidates.length === 1 ? "candidate" : "candidates"}`}
          </Text>
          {error ? (
            <Text accessibilityRole="alert" style={styles.copy}>
              {error}
            </Text>
          ) : null}
          {page && !checking ? (
            <>
              {!error && page.result.checked < pageSize ? (
                <Text accessibilityRole="alert" style={styles.copy}>
                  Some balances could not be checked. You can retry this group.
                </Text>
              ) : null}
              {page.result.held.length === 0 && page.result.checked > 0 ? (
                <Text style={styles.copy}>
                  No positive balances found in the completed checks.
                </Text>
              ) : page.result.held.length > 0 ? (
                <WrenFilmFrame>
                  {page.result.held.map((candidate) => (
                    <WrenListRow
                      key={candidate.contractAddress}
                      title={
                        candidate.catalogLabel
                          ? `${candidate.catalogLabel.name} · ${candidate.catalogLabel.symbol}`
                          : "Incoming token"
                      }
                      subtitle={
                        candidate.observedIncoming
                          ? `${candidate.contractAddress}\nFrom incoming activity`
                          : candidate.contractAddress
                      }
                      accessibilityHint="Opens the Add token flow for this contract"
                      onPress={() => {
                        if (
                          !chain ||
                          activeCheck.current ||
                          !focused.current ||
                          AppState.currentState !== "active"
                        )
                          return;
                        navigateOnce({
                          pathname: "/assets/add",
                          params: {
                            chainId: chain.id,
                            contractAddress: candidate.contractAddress,
                          },
                        });
                      }}
                    />
                  ))}
                </WrenFilmFrame>
              ) : null}
            </>
          ) : null}
          {!page || error || page.result.checked < pageSize ? (
            <WrenButton
              disabled={checking || candidates.length === 0}
              label={error || page ? "Retry checks" : "Check balances"}
              onPress={() => void check(page?.offset ?? 0)}
            />
          ) : null}
          {page && nextOffset < candidates.length ? (
            <WrenButton
              disabled={checking}
              label="Check next candidates"
              onPress={() => void check(nextOffset)}
            />
          ) : null}
          {page && page.offset > 0 ? (
            <WrenButton
              disabled={checking}
              label="Check previous candidates"
              onPress={() =>
                void check(Math.max(0, page.offset - HELD_TOKEN_PAGE_SIZE))
              }
              variant="secondary"
            />
          ) : null}
        </View>
      )}
      {chain && account ? (
        <Text style={styles.copy}>
          Balances are observed through your configured RPC and remain
          unverified.
        </Text>
      ) : null}
      <WrenSheet
        visible={networkPickerOpen}
        onClose={() => setNetworkPickerOpen(false)}
        title="Choose network"
      >
        <WrenSelectionGroup>
          {chains.map((option) => (
            <WrenSelectionOption
              key={option.id}
              label={networkPresentationName(option.id, option.name)}
              selected={option.id === chain?.id}
              onPress={() => {
                setNetworkPickerOpen(false);
                if (option.id !== chain?.id) {
                  invalidate();
                  router.setParams({ chainId: option.id });
                }
              }}
            />
          ))}
        </WrenSelectionGroup>
      </WrenSheet>
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  group: { gap: wrenSpace[3] },
  copy: { ...wrenTextStyles.body, color: wrenColors.textMuted },
});
