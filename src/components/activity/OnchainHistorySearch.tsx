import { Keyboard, StyleSheet, Text, View } from "react-native";

import { HISTORY_BLOCKS } from "../../adapters/rpc/onchainActivity";
import type { useOnchainHistorySearch } from "../../application/useOnchainHistorySearch";
import { wrenSpace, wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenInput } from "../WrenInput";

export function OnchainHistorySearch({
  history,
  networkName,
  disabled = false,
}: {
  readonly history: ReturnType<typeof useOnchainHistorySearch>;
  readonly networkName: string;
  readonly disabled?: boolean;
}) {
  const { result, busy, failure, changeFilter, filters, search, mode } =
    history;
  const { endBlock, contract } = filters;
  const block = endBlock.trim();
  const start = block ? Number(block) + 1 : undefined;
  const blockError =
    start !== undefined &&
    (!/^[0-9]+$/u.test(block) || !Number.isSafeInteger(start));
  const token = mode === "approvals" ? contract.trim().toLowerCase() : "";
  const contractError = token !== "" && !/^0x[0-9a-f]{40}$/u.test(token);
  const searchDisabled = disabled || blockError || contractError;
  const range = result?.phase === "range" ? result : undefined;
  const earlier = range && range.from > 0 && !failure;
  const retry =
    failure ?? (range?.partial ? { before: range.to + 1 } : undefined);
  const startLabel = block ? "Search blocks" : "Search recent blocks";
  const runSearch = (before: number | undefined) => {
    Keyboard.dismiss();
    void search(before, token || undefined);
  };
  return (
    <View style={styles.group}>
      <Text style={wrenTextStyles.small}>
        {networkName} · Up to {HISTORY_BLOCKS[mode].toLocaleString()} blocks per
        search
      </Text>
      <WrenInput
        label="End at block (optional)"
        value={endBlock}
        valueRole="technical"
        inputMode="numeric"
        editable={!disabled && !busy}
        {...(blockError && { error: "Enter a whole block number." })}
        onChangeText={(value) => changeFilter("endBlock", value)}
      />
      {mode === "approvals" ? (
        <WrenInput
          label="Token or NFT contract (optional)"
          value={contract}
          valueRole="technical"
          editable={!disabled && !busy}
          {...(contractError && { error: "Enter a 0x contract address." })}
          onChangeText={(value) => changeFilter("contract", value)}
        />
      ) : null}
      {range ? (
        <Text accessibilityLiveRegion="polite" style={wrenTextStyles.small}>
          {range.partial ? "Limited results for blocks" : "Searched blocks"}{" "}
          {range.from.toLocaleString()}–{range.to.toLocaleString()}
          {" · "}
          {range.matches.toLocaleString()} matching{" "}
          {range.matches === 1 ? "transaction" : "transactions"}
        </Text>
      ) : null}
      {result?.phase === "done" ? (
        <Text accessibilityLiveRegion="polite" style={wrenTextStyles.small}>
          No confirmed blocks in this range.
        </Text>
      ) : null}
      {failure ? (
        <Text accessibilityLiveRegion="polite" style={wrenTextStyles.small}>
          The network could not complete this search.
        </Text>
      ) : null}
      <WrenButton
        label={
          retry ? "Retry range" : earlier ? "Search earlier blocks" : startLabel
        }
        variant="secondary"
        disabled={searchDisabled}
        busy={busy}
        busyLabel="Searching…"
        onPress={() =>
          runSearch(retry ? retry.before : earlier ? range.from : start)
        }
      />
      {range?.partial && range.from > 0 && !failure ? (
        <WrenButton
          label="Search earlier blocks"
          variant="secondary"
          disabled={searchDisabled || busy}
          onPress={() => runSearch(range.from)}
        />
      ) : null}
      {range && !range.partial && range.from > 0 && !failure ? (
        <WrenButton
          label={block ? "Search from end block" : startLabel}
          variant="secondary"
          disabled={searchDisabled || busy}
          onPress={() => runSearch(start)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: wrenSpace[2] },
});
