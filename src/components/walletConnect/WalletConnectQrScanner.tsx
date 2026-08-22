import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";

import { wrenColors, wrenSpace, wrenTextStyles } from "../../design/wren";
import { WrenButton } from "../WrenButton";
import { WrenCameraScanner } from "../WrenCameraScanner";
import { createWalletConnectQrScanGate } from "./walletConnectQrScanGate";

type ScanState = "idle" | "pairing" | "invalid" | "camera-error";

export type WalletConnectQrScannerProps = Readonly<{
  /** Whether the scanner surface is presented. */
  visible: boolean;
  /** Route/sheet focus supplied by the owning navigation surface. */
  focused: boolean;
  /** Receives one validated, trimmed WalletConnect v2 URI at a time. */
  onPairingUri: (uri: string) => Promise<void>;
  /** Lets the controller present its category-specific pairing failure. */
  onPairingFailed: () => void;
  onCancel: () => void;
  onPaired: () => void;
}>;

export function WalletConnectQrScanner({
  focused,
  onCancel,
  onPaired,
  onPairingFailed,
  onPairingUri,
  visible,
}: WalletConnectQrScannerProps) {
  return (
    <ActiveWalletConnectQrScanner
      focused={focused}
      onCancel={onCancel}
      onPaired={onPaired}
      onPairingFailed={onPairingFailed}
      onPairingUri={onPairingUri}
      visible={visible}
    />
  );
}

function ActiveWalletConnectQrScanner({
  focused,
  onCancel,
  onPaired,
  onPairingFailed,
  onPairingUri,
  visible,
}: Pick<
  WalletConnectQrScannerProps,
  | "focused"
  | "onCancel"
  | "onPaired"
  | "onPairingFailed"
  | "onPairingUri"
  | "visible"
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
          onPairingFailed();
        },
      );
    },
    [onPaired, onPairingFailed, onPairingUri],
  );

  const errorMessage =
    scanState === "invalid"
      ? "This is not a WalletConnect QR code."
      : scanState === "camera-error"
        ? "Camera couldn't start. Try again or close the scanner."
        : undefined;
  const cameraActive = scanState === "idle";

  return (
    <WrenCameraScanner
      cameraTestID="walletconnect-qr-camera"
      focused={focused}
      instruction="Point the camera at the app's WalletConnect QR code."
      onBarcodeScanned={scan}
      onCameraError={() => setScanState("camera-error")}
      onCancel={close}
      onLifecycleInactive={resetScan}
      paused={!cameraActive}
      pausedLabel={
        scanState === "pairing"
          ? "Connecting…"
          : scanState === "invalid"
            ? "Scan paused"
            : "Camera unavailable"
      }
      testID="walletconnect-qr-scanner"
      title="Scan WalletConnect QR"
      visible={visible}
    >
      {errorMessage ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {errorMessage}
        </Text>
      ) : null}

      <View style={styles.actions}>
        {scanState === "invalid" || scanState === "camera-error" ? (
          <WrenButton
            label={scanState === "invalid" ? "Scan again" : "Try again"}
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
    </WrenCameraScanner>
  );
}

const styles = StyleSheet.create({
  error: { ...wrenTextStyles.small, color: wrenColors.warning },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[3],
    width: "100%",
  },
  action: { flexGrow: 1, minWidth: 132 },
});
