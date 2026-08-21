import type { SQLiteDatabase } from "expo-sqlite";
import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

import {
  listRecentRecipients,
  subscribeToRecentRecipients,
} from "../../adapters/sqlite/recentRecipients";
import type { RecentRecipient } from "../../domain/recentRecipients";
import {
  wrenColors,
  wrenFonts,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";

/** Explicit-tap convenience choices. They neither select nor grant trust. */
export function RecentRecipientSuggestions({
  accountId,
  chainId,
  database,
  onChoose,
}: Readonly<{
  readonly accountId: string | undefined;
  readonly chainId: string;
  readonly database: SQLiteDatabase;
  readonly onChoose: (address: string) => void;
}>) {
  const scope = `${accountId ?? ""}\u0000${chainId}`;
  const generation = useRef(0);
  const [snapshot, setSnapshot] = useState<
    Readonly<{
      scope: string;
      recipients: readonly RecentRecipient[];
    }>
  >({ scope: "", recipients: [] });
  const refresh = useCallback(async () => {
    const expected = ++generation.current;
    if (!accountId) {
      setSnapshot({ scope, recipients: [] });
      return;
    }
    try {
      const recipients = await listRecentRecipients(
        database,
        accountId,
        chainId,
      );
      if (expected !== generation.current) return;
      setSnapshot({ scope, recipients });
    } catch {
      if (expected !== generation.current) return;
      // Optional local convenience state must not interrupt sending.
      setSnapshot({ scope, recipients: [] });
    }
  }, [accountId, chainId, database, scope]);
  useEffect(() => {
    queueMicrotask(() => void refresh());
    const unsubscribe = subscribeToRecentRecipients(() => void refresh());
    return () => {
      generation.current += 1;
      unsubscribe();
    };
  }, [refresh]);
  const recipients = snapshot.scope === scope ? snapshot.recipients : [];
  if (recipients.length === 0) return null;
  return (
    <View accessibilityLabel="Recent recipients" style={styles.group}>
      <Text style={styles.label}>Recent recipients</Text>
      <Text style={styles.note}>
        Recent successful local sends only. Wren does not verify these
        addresses.
      </Text>
      <View style={styles.choices}>
        {recipients.slice(0, 6).map((recipient) => (
          <Pressable
            key={recipient.address}
            accessibilityHint="Selects this address for review; it does not send automatically"
            accessibilityLabel={`Choose recent recipient ${recipient.address}`}
            accessibilityRole="button"
            onPress={() => onChoose(recipient.address)}
            style={({ pressed }) => [styles.choice, pressed && styles.pressed]}
          >
            <Text style={styles.address}>
              {compactAddress(recipient.address)}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

function compactAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

const styles = StyleSheet.create({
  group: { gap: wrenSpace[2], marginTop: wrenSpace[3] },
  label: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiSemibold,
  },
  note: { ...wrenTextStyles.caption, color: wrenColors.textMuted },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: wrenSpace[2] },
  choice: {
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.border,
    borderRadius: wrenRadii.control,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: wrenSpace[3],
  },
  address: { ...wrenTextStyles.mono, color: wrenColors.textPrimary },
  pressed: { opacity: 0.72 },
});
