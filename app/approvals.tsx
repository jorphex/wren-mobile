import { useRouter } from "expo-router";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Clipboard from "expo-clipboard";
import { useCallback, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { usePublicDatabase } from "../src/components/PublicDatabaseProvider";
import { RpcAdapterError } from "../src/adapters/rpc/router";
import { NativeTransferSubmissionError } from "../src/application/nativeTransferSubmission";
import { nativeVault } from "../src/adapters/nativeVault/vault";
import { writeWalletNetworkScopePreference } from "../src/adapters/asyncStorage/homeNetworkScopePreference";
import { isProtectedNativePresentationActive } from "../src/adapters/nativeVault/nativePresentation";
import { subscribeToAccountRegistry } from "../src/application/accountRegistry";
import { useAccountProfiles } from "../src/application/useAccountProfiles";
import {
  selectActiveChain,
  subscribeToChainRegistry,
} from "../src/application/chainRegistry";
import { nativeAuthorityCoordinator } from "../src/application/nativeSecretAccounts";
import { revokeObservedTokenApproval } from "../src/application/tokenApprovalsRuntime.native";
import {
  checkTokenAllowance,
  allowanceConfigFingerprint,
  canReviewTokenApproval,
  listObservedTokenApprovals,
  TOKEN_APPROVAL_PAGE_SIZE,
  type ObservedTokenApproval,
  type TokenAllowance,
} from "../src/application/tokenApprovals";
import { useOnchainHistorySearch } from "../src/application/useOnchainHistorySearch";
import { OnchainHistorySearch } from "../src/components/activity/OnchainHistorySearch";
import { findReviewedTokenCatalogEntry } from "../src/domain/reviewedTokenCatalog";
import { formatBaseUnits } from "../src/domain/balance";
import { wrenCopyFeedback } from "../src/components/WrenHaptics";
import { WrenButton } from "../src/components/WrenButton";
import { WrenEmptyState } from "../src/components/WrenEmptyState";
import { WrenIcon } from "../src/components/WrenIcon";
import { useWrenAccessibilityFocus } from "../src/components/WrenFocus";
import { WrenLedgerSection } from "../src/components/WrenLedger";
import { WrenNotice } from "../src/components/WrenNotice";
import { WrenScreen } from "../src/components/WrenScreen";
import { WrenStateView } from "../src/components/WrenStateView";
import { useSingleNavigation } from "../src/components/useSingleNavigation";
import { useWrenFocusEffect } from "../src/components/useWrenFocusEffect";
import { useBalancePrivacyPresentation } from "../src/components/assets/useBalancePrivacyPresentation";
import { wrenColors, wrenSpace, wrenTextStyles } from "../src/design/wren";
import { networkPresentationName } from "../src/design/networkPresentation";

type Snapshot = Awaited<ReturnType<typeof listObservedTokenApprovals>>;
type PageReads = {
  key: string;
  cursor: number;
  values: Map<string, TokenAllowance>;
};
const NO_SCOPES = Object.freeze([]);
const MAXIMUM = (1n << 256n) - 1n;
const PERMIT2_MAXIMUM = (1n << 160n) - 1n;
const wrenMascot = require("../assets/ui/wren-control-center-v1.png") as number;

function permissionLabel(entry: ObservedTokenApproval): string {
  if (entry.kind === "nft-token") return `NFT #${BigInt(entry.tokenId)}`;
  if (entry.kind === "nft-operator") return "NFT operator";
  if (entry.kind === "permit2") return "Permit2 standing allowance";
  return "ERC-20 allowance";
}

export default function TokenApprovalsScreen() {
  const database = usePublicDatabase();
  const router = useRouter();
  const navigateOnce = useSingleNavigation();
  const focusAccessibility = useWrenAccessibilityFocus();
  const titleRef = useRef<Text | null>(null);
  const launchers = useRef(new Map<string, unknown>());
  const privacy = useBalancePrivacyPresentation(database, NO_SCOPES);
  const profiles = useAccountProfiles(database);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [allowances, setAllowances] = useState<
    ReadonlyMap<string, TokenAllowance>
  >(new Map());
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [capable, setCapable] = useState(false);
  const [working, setWorking] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<string>();
  const [copied, setCopied] = useState<string>();
  const [baseUnits, setBaseUnits] = useState<ReadonlySet<string>>(new Set());
  const focused = useRef(false);
  const generation = useRef(0);
  const readAbort = useRef<AbortController | undefined>(undefined);
  const pageReads = useRef<PageReads | undefined>(undefined);
  const attempt = useRef<
    { controller: AbortController; durable: boolean } | undefined
  >(undefined);
  const pendingActivityOperationId = useRef<string | undefined>(undefined);
  const selectedChain = snapshot?.chains.find(
    (chain) => chain.id === snapshot.selectedChainId,
  );
  const history = useOnchainHistorySearch(
    database,
    snapshot?.account,
    selectedChain,
    () => setPage(0),
    "approvals",
  );
  const range = history.result?.phase === "range" ? history.result : undefined;

  const load = useCallback(async () => {
    const currentGeneration = ++generation.current;
    readAbort.current?.abort();
    const controller = new AbortController();
    readAbort.current = controller;
    const ownsView = () =>
      focused.current && currentGeneration === generation.current;
    const current = () => ownsView() && !controller.signal.aborted;
    if (!focused.current || AppState.currentState !== "active") return;
    let timedOut = false;
    let reads: PageReads | undefined;
    const unfinished = new Set<string>();
    const expire = () => {
      timedOut = true;
      controller.abort();
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    setLoading(true);
    try {
      const next = await listObservedTokenApprovals(database, range);
      const status = await nativeVault.getStatus();
      if (!current()) return;
      setSnapshot(next);
      setCapable(
        status.qualificationBuild === true &&
          status.canSignContractCall === true,
      );
      const lastPage = Math.max(
        0,
        Math.ceil(next.entries.length / TOKEN_APPROVAL_PAGE_SIZE) - 1,
      );
      if (page > lastPage) {
        pageReads.current = undefined;
        setAllowances(new Map());
        setPage(lastPage);
        return;
      }
      const visible = next.entries.slice(
        page * TOKEN_APPROVAL_PAGE_SIZE,
        (page + 1) * TOKEN_APPROVAL_PAGE_SIZE,
      );
      const key = JSON.stringify([
        next.account?.id,
        next.selectedChainId,
        page,
        visible.map((entry) => [
          entry.id,
          entry.transactionHash,
          entry.operationId,
        ]),
        next.chains.map((chain) => [
          chain.id,
          chain.enabled,
          allowanceConfigFingerprint(chain),
        ]),
      ]);
      const cached = pageReads.current;
      const currentReads =
        cached?.key === key
          ? cached
          : { key, cursor: 0, values: new Map<string, TokenAllowance>() };
      reads = currentReads;
      pageReads.current = currentReads;
      setAllowances(new Map(currentReads.values));
      // Local record validation must not spend the allowance workers' budget.
      timer = setTimeout(expire, 12_000);
      let index = 0;
      let completedThrough = 0;
      const start = currentReads.cursor;
      const worker = async () => {
        while (current() && index < visible.length - start) {
          const position = index++;
          const entry = visible[start + position];
          if (!entry) continue;
          unfinished.add(entry.id);
          let allowance: TokenAllowance;
          try {
            allowance = await checkTokenAllowance(
              database,
              entry,
              controller.signal,
            );
          } catch {
            if (!current()) return;
            allowance = { phase: "unavailable" };
          }
          if (!current()) return;
          unfinished.delete(entry.id);
          currentReads.values.set(entry.id, allowance);
          completedThrough = Math.max(completedThrough, position + 1);
          // Resume after completed work, so a page deadline cannot keep later
          // rows behind the same initial reads on every refresh.
          currentReads.cursor = (start + completedThrough) % visible.length;
          setAllowances(new Map(currentReads.values));
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(2, visible.length) }, worker),
      );
    } catch {
      if (current())
        setMessage("Approvals could not be checked. Refresh to try again.");
    } finally {
      clearTimeout(timer);
      if (ownsView()) {
        if (timedOut && reads) {
          // An attempted read that expired invalidates even an older success.
          // Untouched rows retain their original Checked time, or Not checked.
          for (const id of unfinished)
            reads.values.set(id, { phase: "unavailable" });
          setAllowances(new Map(reads.values));
        }
        setLoading(false);
      }
    }
  }, [database, page, range]);

  useWrenFocusEffect(
    useCallback(() => {
      focused.current = true;
      void load();
      const invalidate = () => {
        generation.current += 1;
        readAbort.current?.abort();
        pageReads.current = undefined;
        setSnapshot(undefined);
        setAllowances(new Map());
        setCapable(false);
        setMessage(undefined);
        if (AppState.currentState === "active" && !range?.contract) void load();
      };
      const unsubscribeAccount = subscribeToAccountRegistry(invalidate);
      const unsubscribeChain = subscribeToChainRegistry(invalidate);
      const subscription = AppState.addEventListener("change", (state) => {
        if (state === "active") {
          const pendingOp = pendingActivityOperationId.current;
          if (pendingOp && focused.current) {
            pendingActivityOperationId.current = undefined;
            navigateOnce({
              pathname: "/activity/[operationId]",
              params: { operationId: pendingOp },
            });
            return;
          }
          if (!attempt.current) void load();
        } else {
          // Our protected native presenter owns credential interruptions and
          // its own genuine-background cancellation. Also preserve the surface
          // while a durable signed revocation is broadcasting.
          if (
            attempt.current &&
            (isProtectedNativePresentationActive() || attempt.current.durable)
          ) {
            return;
          }
          generation.current += 1;
          readAbort.current?.abort();
          pageReads.current = undefined;
          setSnapshot(undefined);
          setAllowances(new Map());
          if (
            !isProtectedNativePresentationActive() &&
            !attempt.current?.durable
          )
            attempt.current?.controller.abort();
        }
      });
      return () => {
        focused.current = false;
        generation.current += 1;
        readAbort.current?.abort();
        pageReads.current = undefined;
        if (!attempt.current?.durable) attempt.current?.controller.abort();
        unsubscribeAccount();
        unsubscribeChain();
        subscription.remove();
      };
    }, [load, navigateOnce, range]),
  );

  const revoke = async (entry: ObservedTokenApproval) => {
    if (attempt.current || history.busy) return;
    const next = { controller: new AbortController(), durable: false };
    let signedOperationId: string | undefined;
    const openActivity = (operationId: string) => {
      if (!focused.current) return;
      if (AppState.currentState === "active") {
        pendingActivityOperationId.current = undefined;
        navigateOnce({
          pathname: "/activity/[operationId]",
          params: { operationId },
        });
      } else {
        pendingActivityOperationId.current = operationId;
      }
    };
    attempt.current = next;
    setWorking(entry.id);
    setSubmitting(false);
    setMessage(undefined);
    try {
      const result = await revokeObservedTokenApproval(database, entry, {
        signal: next.controller.signal,
        afterNativeSigning: (operationId) => {
          signedOperationId = operationId;
          next.durable = true;
          if (focused.current) setSubmitting(true);
        },
      });
      if ("operation" in result) {
        openActivity(result.operation.operationId);
      } else if (
        focused.current &&
        result.outcome !== "rejected" &&
        result.outcome !== "interrupted"
      ) {
        setMessage(
          "The review ended. Check the permission before trying again.",
        );
      }
    } catch (error) {
      if (signedOperationId) openActivity(signedOperationId);
      else if (focused.current && !next.controller.signal.aborted) {
        const messageText =
          error instanceof RpcAdapterError
            ? "Couldn’t reach this network. Check your network settings in Control and try again."
            : error instanceof NativeTransferSubmissionError
              ? "Couldn’t send the signed revocation. Open Activity to check its status or retry."
              : "Couldn’t open the revocation review. Refresh and make sure you’re on the right network.";
        setMessage(messageText);
      }
    } finally {
      attempt.current = undefined;
      if (focused.current) {
        setWorking(undefined);
        setSubmitting(false);
        void load();
        if (!next.durable)
          focusAccessibility(
            launchers.current.get(entry.id) ?? titleRef.current,
          );
      }
    }
  };

  const copy = async (entry: ObservedTokenApproval) => {
    try {
      if (!(await Clipboard.setStringAsync(entry.spender)))
        throw new Error("clipboard-write-failed");
      wrenCopyFeedback();
      setCopied(entry.id);
      AccessibilityInfo.announceForAccessibility("Spender address copied");
    } catch {
      setMessage("The address could not be copied.");
    }
  };
  const visible =
    snapshot?.entries.slice(
      page * TOKEN_APPROVAL_PAGE_SIZE,
      (page + 1) * TOKEN_APPROVAL_PAGE_SIZE,
    ) ?? [];
  return (
    <WrenScreen
      title="Token approvals"
      titleRef={titleRef}
      onBack={() => router.back()}
      headerAction={
        <WrenButton
          label="Refresh"
          busy={loading}
          busyLabel="Checking…"
          disabled={working !== undefined || history.busy}
          variant="secondary"
          onPress={() => {
            setMessage(undefined);
            void load();
          }}
        />
      }
    >
      {message ? (
        <WrenNotice title="Check approvals" message={message} tone="warning" />
      ) : null}
      {snapshot?.account && selectedChain?.enabled ? (
        <WrenLedgerSection flow title="Find onchain approvals">
          <OnchainHistorySearch
            history={history}
            networkName={networkPresentationName(
              selectedChain.id,
              selectedChain.name,
            )}
            disabled={working !== undefined}
          />
        </WrenLedgerSection>
      ) : null}
      {!snapshot ? (
        <WrenStateView
          kind={loading ? "loading" : "error"}
          title={loading ? "Loading approvals" : "Approvals unavailable"}
          message={
            loading
              ? "Reading this account’s local records."
              : "Refresh to try again."
          }
        />
      ) : !snapshot.account ? (
        <WrenStateView
          title="Choose an account"
          message="Select an account in Wallet to check its token approvals."
          actionLabel="Open Wallet"
          onAction={() => navigateOnce("/")}
        />
      ) : snapshot.entries.length === 0 ? (
        <WrenEmptyState
          image={wrenMascot}
          imageStyle={styles.emptyMascot}
          title="No approvals found"
          message={
            snapshot.contract
              ? "Search earlier blocks for permissions for this contract."
              : "Search the Wallet network for earlier ERC-20, Permit2 and NFT approvals."
          }
        />
      ) : (
        <>
          <Text style={styles.token}>
            {profiles.get(snapshot.account.id)?.label ??
              (snapshot.account.type === "watch"
                ? "Watch account"
                : "Local account")}
          </Text>
          <Text selectable style={styles.owner}>
            {snapshot.account.address}
          </Text>
          {snapshot.account.type === "watch" ? (
            <Text style={styles.hint}>Watch-only account</Text>
          ) : null}
          <WrenLedgerSection
            title={
              snapshot.contract
                ? "Permissions for this contract"
                : "Observed permissions"
            }
            footer={
              <Text style={styles.hint}>
                Current approvals are checked directly on the network. Permit2
                shows active on-chain spending limits.
              </Text>
            }
          >
            {visible.map((entry) => {
              const chain = snapshot.chains.find(
                (chain) => chain.id === entry.chainId,
              );
              const networkName = chain
                ? networkPresentationName(chain.id, chain.name)
                : entry.chainId;
              const nft =
                entry.kind === "nft-token" || entry.kind === "nft-operator";
              const catalogDefinition = nft
                ? undefined
                : findReviewedTokenCatalogEntry(entry.chainId, entry.token)
                    ?.definition;
              const definition =
                catalogDefinition ??
                (nft
                  ? undefined
                  : snapshot.customTokens.get(
                      `${entry.chainId}/${entry.token.toLowerCase()}`,
                    ));
              const savedSpender = snapshot.spenderLabels.get(
                entry.spender.toLowerCase(),
              );
              const allowance = allowances.get(entry.id);
              const current = allowance?.phase === "current";
              const maximum =
                entry.kind === "permit2" ? PERMIT2_MAXIMUM : MAXIMUM;
              const value = current
                ? nft
                  ? allowance.amount === 0n
                    ? "No permission"
                    : entry.kind === "nft-operator"
                      ? "All NFTs in this contract"
                      : "Token approved"
                  : privacy.accountValuesHidden
                    ? "••••"
                    : allowance.permit2?.expired
                      ? "Expired"
                      : allowance.amount === maximum
                        ? catalogDefinition || entry.kind === "permit2"
                          ? "Unlimited"
                          : "Maximum"
                        : definition && !baseUnits.has(entry.id)
                          ? `${formatBaseUnits(allowance.amount, definition.decimals)} ${definition.symbol}`
                          : `${allowance.amount} base units`
                : allowance?.phase === "network-off"
                  ? "Network disabled"
                  : allowance?.phase === "unavailable"
                    ? "Permission unavailable"
                    : loading
                      ? "Checking permission…"
                      : "Not checked";
              const readOnlyToken =
                entry.operationId !== null && !catalogDefinition;
              const signing =
                capable &&
                snapshot.account?.type !== "watch" &&
                canReviewTokenApproval(entry);
              const sameNetwork = snapshot.selectedChainId === entry.chainId;
              return (
                <View key={entry.id} style={styles.row}>
                  <Text style={styles.token}>
                    {definition?.name ?? permissionLabel(entry)}
                  </Text>
                  {definition ? (
                    <Text style={styles.hint}>{permissionLabel(entry)}</Text>
                  ) : null}
                  {!catalogDefinition && definition ? (
                    <Text style={styles.hint}>Unverified token details</Text>
                  ) : null}
                  <Text style={styles.hint}>{networkName}</Text>
                  <Text selectable style={styles.address}>
                    {entry.token}
                  </Text>
                  {current &&
                  !catalogDefinition &&
                  definition &&
                  !allowance.permit2?.expired &&
                  allowance.amount !== maximum &&
                  !privacy.accountValuesHidden ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${value}. ${baseUnits.has(entry.id) ? "Show token units" : "Show raw amount"}`}
                      onPress={() =>
                        setBaseUnits((previous) => {
                          const next = new Set(previous);
                          if (next.has(entry.id)) next.delete(entry.id);
                          else next.add(entry.id);
                          return next;
                        })
                      }
                      style={({ pressed }) => [
                        styles.amountControl,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.value}>{value}</Text>
                      <Text style={styles.hint}>
                        {baseUnits.has(entry.id)
                          ? "Show token units"
                          : "Show raw amount"}
                      </Text>
                    </Pressable>
                  ) : (
                    <Text style={styles.value}>{value}</Text>
                  )}
                  {current &&
                  allowance.permit2 &&
                  allowance.amount > 0n &&
                  allowance.permit2.availableAmount === 0n &&
                  !allowance.permit2.expired &&
                  !privacy.accountValuesHidden ? (
                    <Text style={styles.hint}>
                      Permit2 has no token allowance to spend
                    </Text>
                  ) : null}
                  {current ? (
                    <Text style={styles.hint}>
                      Checked{" "}
                      {new Date(allowance.checkedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </Text>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Copy spender address ${savedSpender ? `${savedSpender}, saved contact, ` : ""}${entry.spender}`}
                    onPress={() => void copy(entry)}
                    style={({ pressed }) => [
                      styles.spender,
                      pressed && styles.pressed,
                    ]}
                  >
                    <View style={styles.identity}>
                      <Text style={styles.hint}>
                        {copied === entry.id ? "Spender copied" : "Spender"}
                      </Text>
                      {snapshot.spenderLabels.get(
                        entry.spender.toLowerCase(),
                      ) ? (
                        <Text style={styles.hint}>
                          Saved contact ·{" "}
                          {snapshot.spenderLabels.get(
                            entry.spender.toLowerCase(),
                          )}
                        </Text>
                      ) : null}
                      <Text style={styles.address}>{entry.spender}</Text>
                    </View>
                    <WrenIcon
                      name="copy"
                      size={17}
                      color={wrenColors.textSecondary}
                    />
                  </Pressable>
                  {signing && chain?.enabled && !sameNetwork ? (
                    <WrenButton
                      ref={(target) => {
                        launchers.current.set(entry.id, target);
                      }}
                      label={`Use ${networkName} in Wallet`}
                      variant="secondary"
                      disabled={working !== undefined || history.busy}
                      onPress={() => {
                        if (attempt.current || history.busy) return;
                        attempt.current = {
                          controller: new AbortController(),
                          durable: false,
                        };
                        setWorking(entry.id);
                        void selectActiveChain(
                          database,
                          nativeAuthorityCoordinator,
                          chain.id,
                        )
                          .then(async () => {
                            const saved =
                              await writeWalletNetworkScopePreference(
                                AsyncStorage,
                                chain.id,
                              );
                            if (!saved && focused.current)
                              setMessage(
                                "The network is selected for this session. Open Wallet to save its network view.",
                              );
                          })
                          .catch(() =>
                            setMessage(
                              "The Wallet network could not be changed.",
                            ),
                          )
                          .finally(() => {
                            attempt.current = undefined;
                            if (focused.current) {
                              setWorking(undefined);
                              void load();
                            }
                          });
                      }}
                    />
                  ) : (
                    <WrenButton
                      ref={(target) => {
                        launchers.current.set(entry.id, target);
                      }}
                      label={
                        readOnlyToken
                          ? "Read-only token"
                          : !signing
                            ? snapshot.account?.type === "watch"
                              ? "Watch-only account"
                              : "Review unavailable"
                            : current && allowance.amount === 0n
                              ? "No permission"
                              : "Revoke"
                      }
                      variant="secondary"
                      busy={working === entry.id}
                      busyLabel={submitting ? "Submitting…" : "Opening review…"}
                      disabled={
                        working !== undefined ||
                        history.busy ||
                        !signing ||
                        !sameNetwork ||
                        !current ||
                        allowance.amount === 0n
                      }
                      onPress={() => void revoke(entry)}
                    />
                  )}
                </View>
              );
            })}
          </WrenLedgerSection>
          {snapshot.entries.length > TOKEN_APPROVAL_PAGE_SIZE ? (
            <View style={styles.pages}>
              <WrenButton
                label="Previous"
                variant="secondary"
                disabled={page === 0 || working !== undefined}
                onPress={() => setPage((value) => value - 1)}
              />
              <WrenButton
                label="Next"
                variant="secondary"
                disabled={
                  (page + 1) * TOKEN_APPROVAL_PAGE_SIZE >=
                    snapshot.entries.length || working !== undefined
                }
                onPress={() => setPage((value) => value + 1)}
              />
            </View>
          ) : null}
        </>
      )}
    </WrenScreen>
  );
}

const styles = StyleSheet.create({
  owner: {
    ...wrenTextStyles.mono,
    marginBottom: wrenSpace[3],
    color: wrenColors.textSecondary,
  },
  hint: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  row: {
    paddingHorizontal: 14,
    paddingVertical: wrenSpace[3],
    gap: wrenSpace[2],
  },
  token: wrenTextStyles.heading,
  value: wrenTextStyles.mono,
  amountControl: { minHeight: 48, gap: wrenSpace[1], justifyContent: "center" },
  address: { ...wrenTextStyles.mono, color: wrenColors.textSecondary },
  spender: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: wrenSpace[3],
    paddingVertical: wrenSpace[2],
  },
  pressed: { opacity: 0.65 },
  identity: { flex: 1, gap: wrenSpace[1] },
  pages: { flexDirection: "row", flexWrap: "wrap", gap: wrenSpace[3] },
  emptyMascot: { height: 64, width: 64 },
});
