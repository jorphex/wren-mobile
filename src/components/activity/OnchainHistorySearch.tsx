import { StyleSheet, Text, View } from "react-native";

import { HISTORY_BLOCKS } from "../../adapters/rpc/onchainActivity";
import type { useOnchainHistorySearch } from "../../application/useOnchainHistorySearch";
import { wrenSpace, wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";

export function OnchainHistorySearch({
  history,
  networkName,
  disabled = false,
}: {
  readonly history: ReturnType<typeof useOnchainHistorySearch>;
  readonly networkName: string;
  readonly disabled?: boolean;
}) {
  const { result, busy, failure, search } = history;
  const range = result?.phase === "range" ? result : undefined;
  const earlier = range && range.from > 0 && !failure;
  const retry =
    failure ?? (range?.partial ? { before: range.to + 1 } : undefined);
  return (
    <View style={styles.group}>
      <Text style={wrenTextStyles.small}>
        {networkName} · Up to {HISTORY_BLOCKS[history.mode].toLocaleString()}{" "}
        blocks per search
      </Text>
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
          retry
            ? "Retry range"
            : earlier
              ? "Search earlier blocks"
              : "Search recent blocks"
        }
        variant="secondary"
        disabled={disabled}
        busy={busy}
        busyLabel="Searching…"
        onPress={() =>
          void search(retry ? retry.before : earlier ? range.from : undefined)
        }
      />
      {range?.partial && range.from > 0 && !failure ? (
        <WrenButton
          label="Search earlier blocks"
          variant="secondary"
          disabled={disabled || busy}
          onPress={() => void search(range.from)}
        />
      ) : null}
      {range && !range.partial && range.from > 0 && !failure ? (
        <WrenButton
          label="Search recent blocks"
          variant="secondary"
          disabled={disabled || busy}
          onPress={() => void search()}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  group: { gap: wrenSpace[2] },
});
