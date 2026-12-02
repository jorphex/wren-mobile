import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";

import {
  inspectReadOnlyInputWithConfiguredRpc,
  type ReadOnlyInspectorConfiguredRpcPort,
  type ReadOnlyInspectionResult,
} from "../../application/readOnlyInspector";
import { subscribeToChainRegistry } from "../../application/chainRegistry";
import type { SimulatedBalanceChanges } from "../../domain/rpcEvidence";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";
import { WrenActionShelf } from "../WrenActionShelf";
import { WrenFactRow, WrenFormSection, WrenLedgerSection } from "../WrenLedger";
import { WrenNotice } from "../WrenNotice";
import { WrenScreen } from "../WrenScreen";
import { WrenSelectionGroup, WrenSelectionOption } from "../WrenSelection";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";

type InspectorMode = "transaction" | "calldata" | "typed-data" | "json-rpc";

const MODE_COPY: Readonly<Record<InspectorMode, string>> = Object.freeze({
  transaction: "Paste an unsigned transaction JSON object.",
  calldata: "Paste calldata. Add context if available.",
  "typed-data": "Paste typed-data (EIP-712) JSON.",
  "json-rpc": "Paste one supported JSON-RPC request.",
});

function inputFor(
  mode: InspectorMode,
  input: string,
  chainId: string,
  from: string,
  to: string,
  value: string,
  typedDataVersion: "V3" | "V4",
): unknown {
  if (mode === "calldata") {
    return Object.freeze({
      kind: "calldata",
      data: input,
      ...(chainId.trim() ? { chainId: chainId.trim() } : {}),
      ...(from.trim() ? { from: from.trim() } : {}),
      ...(to.trim() ? { to: to.trim() } : {}),
      ...(value.trim() ? { value: value.trim() } : {}),
    });
  }
  return Object.freeze({
    kind: mode,
    input,
    ...(mode === "typed-data" ? { version: typedDataVersion } : {}),
    ...(mode !== "transaction" && chainId.trim()
      ? { chainId: chainId.trim() }
      : {}),
  });
}

export function ReadOnlyInspectorScreen({
  configuredRpc,
}: Readonly<{ configuredRpc: ReadOnlyInspectorConfiguredRpcPort }>) {
  const router = useRouter();
  const largeText = useWrenLargeTextLayout();
  const stackModeChoices = largeText;
  const [mode, setMode] = useState<InspectorMode>("transaction");
  const [input, setInput] = useState("");
  const [chainId, setChainId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [value, setValue] = useState("");
  const [typedDataVersion, setTypedDataVersion] = useState<"V3" | "V4">("V4");
  const [result, setResult] = useState<ReadOnlyInspectionResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const activeController = useRef<AbortController | undefined>(undefined);
  const focused = useRef(false);
  const foreground = useRef(AppState.currentState === "active");

  const cancel = useCallback(() => {
    generation.current += 1;
    activeController.current?.abort();
    activeController.current = undefined;
    setBusy(false);
  }, []);

  const invalidateResult = useCallback(() => {
    cancel();
    setResult(undefined);
    setError(undefined);
  }, [cancel]);

  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      return () => {
        focused.current = false;
        invalidateResult();
      };
    }, [invalidateResult]),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      foreground.current = next === "active";
      if (!foreground.current) invalidateResult();
    });
    return () => subscription.remove();
  }, [invalidateResult]);

  useEffect(
    () =>
      subscribeToChainRegistry(() => {
        invalidateResult();
      }),
    [invalidateResult],
  );

  const inspect = useCallback(async () => {
    cancel();
    if (!focused.current || !foreground.current) return;
    const current = ++generation.current;
    const controller = new AbortController();
    activeController.current = controller;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    try {
      const next = await inspectReadOnlyInputWithConfiguredRpc(
        inputFor(mode, input, chainId, from, to, value, typedDataVersion),
        configuredRpc,
        { signal: controller.signal },
      );
      if (
        current !== generation.current ||
        controller.signal.aborted ||
        !focused.current ||
        !foreground.current
      ) {
        return;
      }
      setResult(next);
    } catch {
      if (
        current === generation.current &&
        !controller.signal.aborted &&
        focused.current &&
        foreground.current
      ) {
        setError("Check the selected type and input format, then try again.");
      }
    } finally {
      if (current === generation.current) {
        activeController.current = undefined;
        setBusy(false);
      }
    }
  }, [
    cancel,
    chainId,
    configuredRpc,
    from,
    input,
    mode,
    to,
    typedDataVersion,
    value,
  ]);

  const clear = useCallback(() => {
    cancel();
    setInput("");
    setChainId("");
    setFrom("");
    setTo("");
    setValue("");
    setError(undefined);
    setResult(undefined);
  }, [cancel]);
  const canClear = Boolean(
    input.trim() ||
    chainId.trim() ||
    from.trim() ||
    to.trim() ||
    value.trim() ||
    result ||
    error,
  );

  return (
    <WrenScreen
      actionShelf={
        <WrenActionShelf>
          <WrenButton
            busy={busy}
            busyLabel="Inspecting…"
            disabled={!input.trim()}
            label="Inspect"
            onPress={() => void inspect()}
            style={styles.action}
          />
          <WrenButton
            disabled={busy || !canClear}
            label="Clear"
            onPress={clear}
            style={styles.action}
            variant="secondary"
          />
        </WrenActionShelf>
      }
      backLabel="Control"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/control")
      }
      title="Inspector"
    >
      <WrenFormSection title="Input">
        <WrenSelectionGroup style={styles.modeRow}>
          {(Object.keys(MODE_COPY) as InspectorMode[]).map((candidate) => (
            <WrenSelectionOption
              compact
              key={candidate}
              label={modeLabel(candidate)}
              onPress={() => {
                cancel();
                setMode(candidate);
                setResult(undefined);
                setError(undefined);
              }}
              selected={mode === candidate}
              style={[
                styles.modeButton,
                stackModeChoices && styles.modeButtonStacked,
              ]}
            />
          ))}
        </WrenSelectionGroup>
        <Text style={styles.note}>{MODE_COPY[mode]}</Text>
        <WrenInput
          autoCapitalize="none"
          autoCorrect={false}
          label={mode === "calldata" ? "Calldata" : "Pasted JSON"}
          maxLength={65_536}
          multiline
          onChangeText={(next) => {
            invalidateResult();
            setInput(next);
          }}
          placeholder={mode === "calldata" ? "0x…" : "{ … }"}
          style={styles.input}
          value={input}
          valueRole="technical"
        />
        <Text style={styles.note}>
          Wren decodes input locally. With complete transaction context, Wren
          sends call details to the configured RPC.
        </Text>
      </WrenFormSection>
      {mode === "calldata" ? (
        <WrenFormSection title="Context">
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="Chain ID (optional)"
            onChangeText={(next) => {
              invalidateResult();
              setChainId(next);
            }}
            placeholder="eip155:1"
            value={chainId}
            valueRole="technical"
          />
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="From address (optional)"
            onChangeText={(next) => {
              invalidateResult();
              setFrom(next);
            }}
            placeholder="0x…"
            value={from}
            valueRole="technical"
          />
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="To address (optional)"
            onChangeText={(next) => {
              invalidateResult();
              setTo(next);
            }}
            placeholder="0x…"
            value={to}
            valueRole="technical"
          />
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="Value (optional)"
            onChangeText={(next) => {
              invalidateResult();
              setValue(next);
            }}
            placeholder="0x0"
            value={value}
            valueRole="technical"
          />
        </WrenFormSection>
      ) : mode === "typed-data" || mode === "json-rpc" ? (
        <WrenFormSection title="Context">
          <WrenInput
            autoCapitalize="none"
            autoCorrect={false}
            label="Chain ID (optional)"
            onChangeText={(next) => {
              invalidateResult();
              setChainId(next);
            }}
            placeholder="eip155:1"
            value={chainId}
            valueRole="technical"
          />
          {mode === "typed-data" ? (
            <View style={styles.versionRow}>
              <Text style={styles.label}>Typed-data version</Text>
              <WrenSelectionGroup style={styles.versionButtons}>
                {(["V4", "V3"] as const).map((candidate) => (
                  <WrenSelectionOption
                    compact
                    key={candidate}
                    label={candidate}
                    onPress={() => {
                      invalidateResult();
                      setTypedDataVersion(candidate);
                    }}
                    selected={typedDataVersion === candidate}
                    style={styles.versionButton}
                  />
                ))}
              </WrenSelectionGroup>
            </View>
          ) : null}
        </WrenFormSection>
      ) : null}
      {error ? (
        <WrenNotice
          message={error}
          title="Can’t inspect this input"
          tone="warning"
        />
      ) : null}
      {result ? <InspectionResult result={result} /> : null}
    </WrenScreen>
  );
}

function InspectionResult({
  result,
}: Readonly<{ result: ReadOnlyInspectionResult }>) {
  const { inspection, configuredRpc } = result;
  return (
    <View accessibilityLiveRegion="polite" style={styles.result}>
      <WrenLedgerSection title="Local inspection">
        <Fact label="Kind" value={inspection.kind} />
        <Fact label="Source" value={inspection.source} />
        {inspection.sourceMethod ? (
          <Fact label="Request method" value={inspection.sourceMethod} />
        ) : null}
        {inspection.missingContext.length ? (
          <Fact
            label="Missing context"
            value={inspection.missingContext.join(", ")}
          />
        ) : null}
        {inspection.kind !== "typed-data" && inspection.requestedBlock ? (
          <Fact label="Requested block" value={inspection.requestedBlock} />
        ) : null}
        {inspection.kind === "typed-data" ? (
          <TypedDataFacts inspection={inspection} />
        ) : (
          <TransactionFacts inspection={inspection} />
        )}
      </WrenLedgerSection>
      <WrenLedgerSection
        footer={
          configuredRpc.status === "succeeded" ? (
            <Text style={styles.note}>
              {configuredRpc.simulation
                ? "Advisory preview from current RPC state using the displayed call details. Amounts are net changes for the From address, in base units, before network fees."
                : "Simulation unavailable from the configured RPC."}
            </Text>
          ) : undefined
        }
        flow={configuredRpc.status !== "succeeded"}
        title="Configured RPC evidence"
      >
        {configuredRpc.status === "succeeded" ? (
          <>
            <Fact
              label={
                configuredRpc.simulation ? "Simulated gas" : "Estimated gas"
              }
              value={configuredRpc.gasUsed ?? "Available"}
              technical
            />
            {configuredRpc.simulation ? (
              <SimulatedAssetFacts simulation={configuredRpc.simulation} />
            ) : null}
          </>
        ) : (
          <WrenNotice
            message={configuredRpc.reason}
            title={
              configuredRpc.status === "not-requested"
                ? "No RPC request"
                : configuredRpc.status === "reverted"
                  ? "Simulation failed"
                  : "RPC evidence unavailable"
            }
            tone="info"
          />
        )}
      </WrenLedgerSection>
    </View>
  );
}

function SimulatedAssetFacts({
  simulation,
}: Readonly<{ simulation: SimulatedBalanceChanges }>) {
  const { nativeDelta, tokens, omittedTokenChanges } = simulation;
  return (
    <>
      {nativeDelta !== undefined ? (
        <Fact
          label="Native balance change"
          value={signedDelta(nativeDelta)}
          technical
        />
      ) : null}
      {tokens.map(({ token, delta }) => (
        <WrenFactRow
          detail={token}
          key={token}
          label="Token balance change"
          stacked
          value={signedDelta(delta)}
          valueRole="technical"
        />
      ))}
      {omittedTokenChanges ? (
        <Fact
          label="Additional token changes"
          value={String(omittedTokenChanges)}
        />
      ) : null}
      {nativeDelta === undefined && tokens.length === 0 ? (
        <Fact
          label="Asset effects"
          value="No balance changes reported for the From address."
        />
      ) : null}
    </>
  );
}

function signedDelta(value: string): string {
  return value === "0" || value.startsWith("-") ? value : `+${value}`;
}

function TransactionFacts({
  inspection,
}: Readonly<{
  inspection: Extract<
    ReadOnlyInspectionResult["inspection"],
    { kind: "transaction" | "calldata" }
  >;
}>) {
  const { transaction } = inspection;
  return (
    <>
      <Fact label="Chain" value={transaction.chainId ?? "Not supplied"} />
      <Fact label="From" value={transaction.from ?? "Not supplied"} technical />
      <Fact
        label="To"
        value={transaction.to ?? "Contract creation"}
        technical
      />
      <Fact label="Value" value={transaction.value} technical />
      {transaction.gasLimit ? (
        <Fact label="Gas limit" value={transaction.gasLimit} technical />
      ) : null}
      <Fact label="Transaction type" value={transaction.type} technical />
      <Fact label="Calldata" value={transaction.data || "0x"} technical />
      <Fact
        label="Decode"
        value={
          inspection.decode.method ??
          inspection.decode.reason ??
          "No bundled decode"
        }
      />
      {inspection.decode.signature ? (
        <Fact label="Signature" value={inspection.decode.signature} technical />
      ) : null}
      {inspection.decode.arguments?.map((argument) => (
        <Fact
          key={`${argument.name}/${argument.type}`}
          label={`${argument.name || "Argument"} (${argument.type})`}
          value={argument.value}
          technical
        />
      ))}
    </>
  );
}

function TypedDataFacts({
  inspection,
}: Readonly<{
  inspection: Extract<
    ReadOnlyInspectionResult["inspection"],
    { kind: "typed-data" }
  >;
}>) {
  const { typedData } = inspection;
  return (
    <>
      <Fact label="Version" value={typedData.version} />
      <Fact label="Primary type" value={typedData.primaryType} />
      <Fact
        label="Signer"
        value={typedData.signer ?? "Not supplied"}
        technical
      />
      <Fact
        label="Domain chain"
        value={typedData.domain.chainId ?? "Not supplied"}
      />
      {typedData.risks.length ? (
        <Fact label="Domain risks" value={typedData.risks.join(", ")} />
      ) : null}
      <CanonicalJson value={typedData.canonicalJson} />
    </>
  );
}

function CanonicalJson({ value }: Readonly<{ value: string }>) {
  const [expanded, setExpanded] = useState(false);
  return (
    <View style={styles.canonicalBlock}>
      <Text style={styles.canonicalLabel}>Canonical JSON</Text>
      {expanded ? (
        <WrenButton
          label="Show less"
          onPress={() => setExpanded(false)}
          style={styles.canonicalToggle}
          variant="secondary"
        />
      ) : null}
      <Text
        accessibilityLabel="Canonical typed-data JSON"
        numberOfLines={expanded ? undefined : 6}
        selectable
        style={styles.canonical}
      >
        {value}
      </Text>
      {!expanded ? (
        <WrenButton
          label="Show full JSON"
          onPress={() => setExpanded(true)}
          style={styles.canonicalToggle}
          variant="secondary"
        />
      ) : null}
    </View>
  );
}

function Fact({
  label,
  technical = false,
  value,
}: Readonly<{ label: string; value: string; technical?: boolean }>) {
  return (
    <WrenFactRow
      label={label}
      value={value}
      valueRole={technical ? "technical" : "text"}
    />
  );
}

function modeLabel(mode: InspectorMode): string {
  switch (mode) {
    case "transaction":
      return "Transaction";
    case "calldata":
      return "Calldata";
    case "typed-data":
      return "Typed data";
    case "json-rpc":
      return "JSON-RPC";
  }
}

const styles = StyleSheet.create({
  modeRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[2],
  },
  modeButton: { flexBasis: "47%", flexGrow: 1 },
  modeButtonStacked: { flexBasis: "100%", minWidth: 0 },
  note: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  input: { minHeight: 132, textAlignVertical: "top" },
  versionRow: { gap: wrenSpace[2] },
  label: { ...wrenTextStyles.caption, color: wrenColors.textSecondary },
  versionButtons: {
    flexDirection: "row",
    gap: wrenSpace[2],
    paddingVertical: wrenSpace[1],
  },
  versionButton: { flex: 1 },
  action: { flex: 1 },
  result: {
    gap: wrenSpace[3],
  },
  canonical: {
    ...wrenTextStyles.mono,
    backgroundColor: wrenColors.inset,
    borderRadius: wrenRadii.input,
    color: wrenColors.textTertiary,
    padding: wrenSpace[3],
  },
  canonicalBlock: {
    alignSelf: "stretch",
    backgroundColor: wrenColors.filmFrame,
    borderColor: wrenColors.filmFrameBorder,
    borderRadius: wrenRadii.emphasized,
    borderWidth: 1,
    gap: wrenSpace[2],
    padding: wrenSpace[3],
    width: "100%",
  },
  canonicalLabel: {
    ...wrenTextStyles.body,
    color: wrenColors.textSecondary,
  },
  canonicalToggle: { alignSelf: "flex-start" },
});
