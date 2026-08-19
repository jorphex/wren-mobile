import { CameraView, useCameraPermissions } from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  AppState,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
} from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { createWalletConnectQrScanGate } from "./walletConnectQrScanGate";

type ScanState =
  "idle" | "pairing" | "invalid" | "pairing-error" | "camera-error";

export type WalletConnectQrScannerProps = Readonly<{
  /** Whether the scanner surface is presented. */
  visible: boolean;
  /** Route/sheet focus supplied by the owning navigation surface. */
  focused: boolean;
  /** Receives one validated, trimmed WalletConnect v2 URI at a time. */
  onPairingUri: (uri: string) => Promise<void>;
  onCancel: () => void;
  onPaired: () => void;
}>;

export function WalletConnectQrScanner({
  focused,
  onCancel,
  onPaired,
  onPairingUri,
  visible,
}: WalletConnectQrScannerProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  const [permissionRequestFailed, setPermissionRequestFailed] = useState(false);
  const active = visible && focused && foreground;

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      setForeground(nextState === "active");
    });
    return () => subscription.remove();
  }, []);

  const askForPermission = useCallback(() => {
    setPermissionRequestFailed(false);
    void requestPermission().catch(() => setPermissionRequestFailed(true));
  }, [requestPermission]);

  if (!visible) return null;

  if (!permission) {
    return (
      <ScannerState
        busy
        message="Checking camera access…"
        onClose={onCancel}
        title="Scan WalletConnect QR"
      />
    );
  }

  if (!permission.granted) {
    return (
      <ScannerState
        actionLabel={permission.canAskAgain ? "Allow camera" : undefined}
        message={
          permissionRequestFailed
            ? "Camera access couldn't be requested. Close the scanner and try again."
            : permission.canAskAgain
              ? "Camera access is only used while this scanner is open."
              : "Allow camera access in system settings, then reopen the scanner."
        }
        onAction={
          permission.canAskAgain && !permissionRequestFailed
            ? askForPermission
            : undefined
        }
        onClose={onCancel}
        title={
          permissionRequestFailed
            ? "Camera unavailable"
            : permission.canAskAgain
              ? "Use your camera"
              : "Camera access is off"
        }
      />
    );
  }

  if (!active) return null;

  return (
    <ActiveWalletConnectQrScanner
      onCancel={onCancel}
      onPaired={onPaired}
      onPairingUri={onPairingUri}
    />
  );
}

function ActiveWalletConnectQrScanner({
  onCancel,
  onPaired,
  onPairingUri,
}: Pick<
  WalletConnectQrScannerProps,
  "onCancel" | "onPaired" | "onPairingUri"
>) {
  const [scanState, setScanState] = useState<ScanState>("idle");
  const scanGate = useRef(createWalletConnectQrScanGate());

  const resetScan = useCallback(() => {
    scanGate.current.reset();
    setScanState("idle");
  }, []);

  useEffect(() => () => scanGate.current.reset(), []);

  const close = useCallback(() => {
    scanGate.current.reset();
    onCancel();
  }, [onCancel]);

  const scan = useCallback(
    ({ data }: Readonly<{ data: string }>) => {
      const admission = scanGate.current.begin(data);
      if (admission.kind === "busy") return;
      if (admission.kind === "invalid") {
        setScanState("invalid");
        return;
      }

      setScanState("pairing");
      void onPairingUri(admission.uri).then(
        () => {
          if (!scanGate.current.isCurrent(admission.token)) return;
          scanGate.current.reset();
          onPaired();
        },
        () => {
          if (!scanGate.current.isCurrent(admission.token)) return;
          scanGate.current.reset();
          setScanState("pairing-error");
        },
      );
    },
    [onPaired, onPairingUri],
  );

  const errorMessage =
    scanState === "invalid"
      ? "That isn't a WalletConnect QR code."
      : scanState === "pairing-error"
        ? "Couldn't connect. Check the code and try again."
        : scanState === "camera-error"
          ? "The camera couldn't start. Close the scanner and try again."
          : undefined;
  const cameraActive = scanState === "idle";

  return (
    <View style={styles.root} testID="walletconnect-qr-scanner">
      <View style={styles.heading}>
        <Text style={styles.title}>Scan WalletConnect QR</Text>
        <Text style={styles.message}>
          Point the camera at the app&apos;s WalletConnect QR code.
        </Text>
      </View>

      <View
        accessibilityLabel="WalletConnect QR camera preview"
        accessibilityRole="image"
        style={styles.preview}
      >
        {cameraActive ? (
          <CameraView
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            facing="back"
            onBarcodeScanned={scan}
            onMountError={() => setScanState("camera-error")}
            style={StyleSheet.absoluteFill}
            testID="walletconnect-qr-camera"
          />
        ) : (
          <View style={styles.cameraPaused}>
            {scanState === "pairing" ? (
              <ActivityIndicator
                accessibilityLabel="Connecting"
                color={wrenColors.gold}
                size="large"
              />
            ) : null}
          </View>
        )}
        <View pointerEvents="none" style={styles.finder} />
      </View>

      {scanState === "pairing" ? (
        <Text accessibilityLiveRegion="polite" style={styles.status}>
          Connecting…
        </Text>
      ) : null}
      {errorMessage ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorMessage}
        </Text>
      ) : null}

      <View style={styles.actions}>
        {errorMessage && scanState !== "camera-error" ? (
          <WrenButton
            label="Scan again"
            onPress={resetScan}
            style={styles.action}
          />
        ) : null}
        <WrenButton
          disabled={scanState === "pairing"}
          label="Cancel"
          onPress={close}
          style={styles.action}
          variant="secondary"
        />
      </View>
    </View>
  );
}

function ScannerState({
  actionLabel,
  busy = false,
  message,
  onAction,
  onClose,
  title,
}: Readonly<{
  actionLabel?: string | undefined;
  busy?: boolean;
  message: string;
  onAction?: (() => void) | undefined;
  onClose: () => void;
  title: string;
}>) {
  return (
    <View
      accessibilityLiveRegion={busy ? "polite" : undefined}
      style={styles.state}
    >
      {busy ? (
        <ActivityIndicator
          accessibilityLabel="Checking camera access"
          color={wrenColors.gold}
        />
      ) : null}
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.message}>{message}</Text>
      <View style={styles.actions}>
        {actionLabel && onAction ? (
          <WrenButton
            label={actionLabel}
            onPress={onAction}
            style={styles.action}
          />
        ) : null}
        <WrenButton
          label="Cancel"
          onPress={onClose}
          style={styles.action}
          variant="secondary"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: wrenSpace[4], width: "100%" },
  heading: { gap: wrenSpace[2] },
  title: wrenTextStyles.heading,
  message: { ...wrenTextStyles.body, color: wrenColors.textTertiary },
  preview: {
    alignSelf: "center",
    aspectRatio: 1,
    backgroundColor: wrenColors.inset,
    borderColor: wrenColors.borderStrong,
    borderRadius: wrenRadii.emphasized,
    borderWidth: 1,
    maxWidth: 360,
    overflow: "hidden",
    width: "100%",
  },
  cameraPaused: {
    alignItems: "center",
    backgroundColor: wrenColors.inset,
    bottom: 0,
    justifyContent: "center",
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
  finder: {
    borderColor: wrenColors.gold,
    borderRadius: wrenRadii.emphasized,
    borderWidth: 2,
    bottom: "15%",
    left: "15%",
    position: "absolute",
    right: "15%",
    top: "15%",
  },
  status: {
    ...wrenTextStyles.small,
    color: wrenColors.textSecondary,
    textAlign: "center",
  },
  error: { ...wrenTextStyles.small, color: wrenColors.warning },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[3],
    width: "100%",
  },
  action: { flexGrow: 1, minWidth: 132 },
  state: { gap: wrenSpace[4], minHeight: 240, width: "100%" },
});
