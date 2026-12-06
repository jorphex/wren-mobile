import * as DocumentPicker from "expo-document-picker";
import { File, Paths } from "expo-file-system";
import { useFocusEffect, useRouter } from "expo-router";
import * as Sharing from "expo-sharing";
import type { SQLiteDatabase } from "expo-sqlite";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentRef,
} from "react";
import { AppState, StyleSheet, Text, View } from "react-native";

import {
  applyWrenMobileSettingsExportRestore,
  createSqliteWrenMobileSettingsBackupPort,
  createWrenMobileSettingsExport,
  previewWrenMobileSettingsExportRestore,
} from "../../application/settingsBackup";
import { waitForForeground } from "../../application/waitForForeground";
import { MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES } from "../../domain/settingsBackup";
import type {
  MobileSettingsRestoreMode,
  WrenMobileSettingsRestorePreview,
} from "../../domain/settingsBackup";
import { WrenActionShelf } from "../WrenActionShelf";
import { WrenButton } from "../WrenButton";
import { WrenFactRow, WrenLedgerSection, WrenFormSection } from "../WrenLedger";
import { WrenNotice, type WrenNoticeTone } from "../WrenNotice";
import { WrenReviewOverlay } from "../WrenReviewOverlay";
import { WrenScreen } from "../WrenScreen";
import { WrenSelectionGroup, WrenSelectionOption } from "../WrenSelection";
import {
  useWrenLargeTextLayout,
  wrenColors,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";

type PendingRestore = Readonly<{
  readonly mode: MobileSettingsRestoreMode;
  readonly source: string;
  readonly preview: WrenMobileSettingsRestorePreview;
}>;

type SettingsDataStatus = Readonly<{
  readonly title: string;
  readonly message: string;
  readonly tone: Extract<
    WrenNoticeTone,
    "success" | "info" | "uncertain" | "danger"
  >;
}>;

export function SettingsDataScreen({
  database,
}: Readonly<{ database: SQLiteDatabase }>) {
  const router = useRouter();
  const largeText = useWrenLargeTextLayout();
  const [mode, setMode] = useState<MobileSettingsRestoreMode>("merge");
  const [pending, setPending] = useState<PendingRestore>();
  const [exportReviewVisible, setExportReviewVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<SettingsDataStatus>();
  const generation = useRef(0);
  const flight = useRef(false);
  const picker = useRef<AbortController | undefined>(undefined);
  const port = useRef(createSqliteWrenMobileSettingsBackupPort(database));
  const exportLauncherRef = useRef<ComponentRef<typeof WrenButton>>(null);

  const finish = useCallback((current: number) => {
    if (current !== generation.current) return;
    flight.current = false;
    setBusy(false);
  }, []);
  const invalidate = useCallback(() => {
    picker.current?.abort();
    picker.current = undefined;
    generation.current += 1;
    flight.current = false;
    setBusy(false);
    setPending(undefined);
    setExportReviewVisible(false);
  }, []);

  useFocusEffect(
    useCallback(
      () => () => {
        invalidate();
      },
      [invalidate],
    ),
  );

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      // The system picker transports public data; it is not a restore approval.
      // Keep the handoff alive while normal app locking still runs.
      if (next !== "active" && !picker.current) invalidate();
    });
    return () => subscription.remove();
  }, [invalidate]);

  const pickRestore = useCallback(async () => {
    if (flight.current) return;
    flight.current = true;
    const current = ++generation.current;
    const handoff = new AbortController();
    picker.current = handoff;
    let file: File | undefined;
    setBusy(true);
    setStatus(undefined);
    setPending(undefined);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: "application/json",
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) throw new Error("missing export");
      file = new File(asset.uri);
      const size = file.size;
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES ||
        file.size !== size
      ) {
        throw new Error("invalid export size");
      }
      const source = await file.text();
      if (
        new TextEncoder().encode(source).byteLength >
        MAX_WREN_MOBILE_SETTINGS_EXPORT_BYTES
      ) {
        throw new Error("invalid export size");
      }
      if (!(await waitForForeground(AppState, handoff.signal))) return;
      const preview = await previewWrenMobileSettingsExportRestore(
        source,
        mode,
        port.current,
      );
      if (current !== generation.current || AppState.currentState !== "active")
        return;
      setPending(Object.freeze({ mode, source, preview }));
    } catch {
      await waitForForeground(AppState, handoff.signal);
      if (
        current === generation.current &&
        AppState.currentState === "active"
      ) {
        setStatus({
          title: "Can’t read export",
          message: "That file is not a Wren settings export. Nothing changed.",
          tone: "danger",
        });
      }
    } finally {
      try {
        file?.delete();
      } catch {
        // Cache cleanup must not obscure the fail-closed import result.
      }
      if (picker.current === handoff) picker.current = undefined;
      finish(current);
    }
  }, [finish, mode]);

  const requestExportReview = useCallback(() => {
    if (flight.current || AppState.currentState !== "active") return;
    setStatus(undefined);
    setExportReviewVisible(true);
  }, []);

  const exportSettings = useCallback(() => {
    if (flight.current || AppState.currentState !== "active") return;
    const current = ++generation.current;
    flight.current = true;
    setBusy(true);
    setExportReviewVisible(false);
    setStatus(undefined);
    void (async () => {
      let file: File | undefined;
      try {
        const exportResult = await createWrenMobileSettingsExport(
          port.current,
          Date.now(),
        );
        if (
          current !== generation.current ||
          AppState.currentState !== "active"
        )
          return;
        file = new File(Paths.cache, `wren-settings-${Date.now()}.json`);
        file.create({ overwrite: true });
        file.write(exportResult.text);
        if (!(await Sharing.isAvailableAsync()))
          throw new Error("sharing unavailable");
        await Sharing.shareAsync(file.uri, {
          dialogTitle: "Export Wren settings",
          mimeType: "application/json",
        });
        if (
          current === generation.current &&
          AppState.currentState === "active"
        ) {
          setStatus({
            title: "Export ready",
            message: "Settings export is ready in the app you chose.",
            tone: "success",
          });
        }
      } catch {
        if (
          current === generation.current &&
          AppState.currentState === "active"
        ) {
          setStatus({
            title: "Can’t export settings",
            message: "Wren could not export settings on this device.",
            tone: "danger",
          });
        }
      } finally {
        try {
          file?.delete();
        } catch {
          // The cache file is non-authoritative and can later be removed by the OS.
        }
        finish(current);
      }
    })();
  }, [finish]);

  const applyRestore = useCallback(async () => {
    if (!pending || pending.preview.status !== "ready" || flight.current)
      return;
    flight.current = true;
    const current = ++generation.current;
    setBusy(true);
    setStatus(undefined);
    try {
      const applied = await applyWrenMobileSettingsExportRestore(
        pending.source,
        pending.mode,
        pending.preview.targetRevision,
        port.current,
      );
      if (current !== generation.current || AppState.currentState !== "active")
        return;
      if (applied.status === "target-changed") {
        setStatus({
          title: "Settings changed",
          message: "Review the file again before restoring.",
          tone: "uncertain",
        });
        setPending(undefined);
        return;
      }
      setPending(undefined);
      setStatus({
        title: "Settings restored",
        message: "Settings restored on this device.",
        tone: "success",
      });
    } catch {
      if (
        current === generation.current &&
        AppState.currentState === "active"
      ) {
        setStatus({
          title: "Can’t restore settings",
          message: "Settings could not be restored. Nothing changed.",
          tone: "danger",
        });
      }
    } finally {
      finish(current);
    }
  }, [finish, pending]);

  return (
    <WrenScreen
      backLabel="Settings"
      onBack={() =>
        router.canGoBack() ? router.back() : router.replace("/settings")
      }
      title="Data"
    >
      <WrenLedgerSection
        footer={
          <View>
            <WrenButton
              disabled={busy}
              label="Export settings"
              onPress={requestExportReview}
              ref={exportLauncherRef}
            />
          </View>
        }
        title="Export"
      >
        <WrenFactRow
          detail="Wallets and secrets are not included."
          label="Includes"
          value="Privacy, notifications, and built-in networks"
        />
      </WrenLedgerSection>
      <WrenFormSection title="Restore">
        <Text style={styles.note}>
          Wallets, contacts, custom networks, and connections stay unchanged.
        </Text>
        <Text style={styles.modeLabel}>Built-in networks</Text>
        <WrenSelectionGroup
          style={[styles.restoreMode, largeText && styles.restoreModeLargeText]}
        >
          {(["merge", "replace"] as const).map((candidate) => (
            <WrenSelectionOption
              key={candidate}
              label={
                candidate === "merge" ? "Merge networks" : "Replace networks"
              }
              onPress={() => {
                setMode(candidate);
                setPending(undefined);
              }}
              selected={mode === candidate}
              disabled={busy}
              style={styles.restoreChoice}
            />
          ))}
        </WrenSelectionGroup>
        <WrenButton
          busy={busy}
          busyLabel="Reading export…"
          label="Choose settings export"
          onPress={() => void pickRestore()}
          variant="secondary"
        />
      </WrenFormSection>
      {pending ? (
        <RestorePreview
          pending={pending}
          busy={busy}
          onApply={() => void applyRestore()}
          onDiscard={() => setPending(undefined)}
        />
      ) : null}
      {status ? (
        <View
          {...(status.tone === "success" || status.tone === "info"
            ? { accessibilityLiveRegion: "polite" as const }
            : {})}
        >
          <WrenNotice
            message={status.message}
            title={status.title}
            tone={status.tone}
          />
        </View>
      ) : null}
      <WrenReviewOverlay
        confirmLabel="Continue to share"
        consequence="Shares preferences and built-in network settings as unencrypted text. Wallets and secrets are not included."
        onCancel={() => setExportReviewVisible(false)}
        onConfirm={exportSettings}
        restoreFocusRef={exportLauncherRef}
        title="Export unencrypted settings?"
        visible={exportReviewVisible}
      />
    </WrenScreen>
  );
}

function RestorePreview({
  busy,
  onApply,
  onDiscard,
  pending,
}: Readonly<{
  busy: boolean;
  onApply: () => void;
  onDiscard: () => void;
  pending: PendingRestore;
}>) {
  const { preview } = pending;
  if (preview.status === "unsupported-built-in-chains") {
    return (
      <WrenNotice
        message={`This Wren version does not include: ${preview.unsupportedBuiltInChainIds.join(", ")}.`}
        title="Can’t restore this export"
        tone="warning"
      >
        <WrenButton label="Discard" onPress={onDiscard} variant="secondary" />
      </WrenNotice>
    );
  }
  const { changes } = preview;
  const networkChanges = [
    changes.enableBuiltInChainIds.length
      ? `Enable ${changes.enableBuiltInChainIds.join(", ")}`
      : null,
    changes.disableBuiltInChainIds.length
      ? `Disable ${changes.disableBuiltInChainIds.join(", ")}`
      : null,
    changes.selectedChain
      ? `Select ${preview.settings.selectedBuiltInChainId}`
      : null,
  ].filter(Boolean);
  return (
    <WrenLedgerSection
      footer={
        <WrenActionShelf>
          <WrenButton
            disabled={busy}
            label="Discard"
            onPress={onDiscard}
            variant="secondary"
          />
          <WrenButton
            busy={busy}
            busyLabel="Restoring…"
            label="Restore settings"
            onPress={onApply}
          />
        </WrenActionShelf>
      }
      title="Review restore"
    >
      <WrenFactRow
        label="Mode"
        value={
          preview.mode === "merge"
            ? "Merge enabled built-in networks"
            : "Replace enabled built-in networks"
        }
      />
      <WrenFactRow
        label="Networks"
        value={
          networkChanges.length
            ? networkChanges.join(". ")
            : "No built-in network change"
        }
      />
      <WrenFactRow
        label="Preferences"
        value={
          changes.balancePrivacy ||
          changes.appPrivacyCover ||
          changes.transactionNotifications
            ? "One or more local preferences will change"
            : "No local preference change"
        }
      />
    </WrenLedgerSection>
  );
}

const styles = StyleSheet.create({
  restoreMode: { flexDirection: "row", gap: wrenSpace[2] },
  restoreModeLargeText: { flexDirection: "column" },
  restoreChoice: { flex: 1 },
  note: { ...wrenTextStyles.small, color: wrenColors.textMuted },
  modeLabel: { ...wrenTextStyles.caption, color: wrenColors.textSecondary },
});
