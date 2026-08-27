import {
  CameraView,
  type BarcodeScanningResult,
  useCameraPermissions,
} from "expo-camera";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ActivityIndicator,
  AppState,
  Linking,
  StyleSheet,
  Text,
  View,
} from "react-native";

import {
  wrenColors,
  wrenRadii,
  wrenSpace,
  wrenTextStyles,
  useWrenReducedMotion,
} from "../design/wren";
import { WrenButton } from "./WrenButton";

export type WrenCameraScannerProps = Readonly<{
  /** The scanner surface is currently presented. */
  visible: boolean;
  /** Route or sheet focus supplied by its owning navigation surface. */
  focused: boolean;
  title: string;
  instruction: string;
  onCancel: () => void;
  /** Receives QR-only scans while this preview is foregrounded and mounted. */
  onBarcodeScanned: (result: BarcodeScanningResult) => void;
  /** Called only for an error from the current, mounted camera generation. */
  onCameraError?: () => void;
  /** Rearms owner-side scan admission when a withdrawn preview becomes active again. */
  onLifecycleActive?: () => void;
  /** Lets an async scan owner withdraw in-flight work on blur/background/close. */
  onLifecycleInactive?: () => void;
  /** Unmount the native preview while caller work is in flight or failed. */
  paused?: boolean;
  /** Concise owner-specific progress label while the preview is paused. */
  pausedLabel?: string;
  /** Rendered below the preview only once camera permission is granted. */
  children?: ReactNode;
  testID?: string;
  cameraTestID?: string;
}>;

/**
 * A single QR-only back-camera surface. Expo permits only one active preview;
 * this component therefore unmounts the preview whenever its screen/sheet is
 * hidden, blurred, backgrounded, or explicitly paused.
 */
export function WrenCameraScanner({
  cameraTestID,
  children,
  focused,
  instruction,
  onBarcodeScanned,
  onCameraError,
  onCancel,
  onLifecycleActive,
  onLifecycleInactive,
  paused = false,
  pausedLabel = "Working…",
  testID,
  title,
  visible,
}: WrenCameraScannerProps) {
  const [permission, requestPermission] = useCameraPermissions();
  const [foreground, setForeground] = useState(
    AppState.currentState === "active",
  );
  const [permissionRequestFailed, setPermissionRequestFailed] = useState(false);
  const reduceMotion = useWrenReducedMotion();
  const lifecycle = useRef({ active: false, generation: 0 });
  const [previewGeneration, setPreviewGeneration] = useState(0);
  const active = visible && focused && foreground;
  const previewActive = active && !paused && permission?.granted === true;

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      setForeground(nextState === "active");
    });
    return () => subscription.remove();
  }, []);

  const wasActive = useRef(active);
  useLayoutEffect(() => {
    if (wasActive.current && !active) onLifecycleInactive?.();
    if (!wasActive.current && active) onLifecycleActive?.();
    wasActive.current = active;
    // The ref fences native callbacks queued by a preview that has since unmounted.
    if (lifecycle.current.active !== previewActive) {
      lifecycle.current = {
        active: previewActive,
        generation: lifecycle.current.generation + 1,
      };
      setPreviewGeneration(lifecycle.current.generation);
    }
  }, [active, onLifecycleActive, onLifecycleInactive, previewActive]);

  const askForPermission = useCallback(() => {
    setPermissionRequestFailed(false);
    void requestPermission().catch(() => setPermissionRequestFailed(true));
  }, [requestPermission]);
  const openSettings = useCallback(() => {
    void Linking.openSettings().catch(() => undefined);
  }, []);

  const scan = useCallback(
    (result: BarcodeScanningResult) => {
      if (
        !lifecycle.current.active ||
        lifecycle.current.generation !== previewGeneration
      ) {
        return;
      }
      onBarcodeScanned(result);
    },
    [onBarcodeScanned, previewGeneration],
  );

  const cameraError = useCallback(() => {
    if (
      !lifecycle.current.active ||
      lifecycle.current.generation !== previewGeneration
    ) {
      return;
    }
    onCameraError?.();
  }, [onCameraError, previewGeneration]);

  if (!visible) return null;

  if (!permission) {
    return (
      <ScannerState busy onClose={onCancel} title={title}>
        Checking camera access…
      </ScannerState>
    );
  }

  if (!permission.granted) {
    const failed = permissionRequestFailed;
    return (
      <ScannerState
        actionLabel={
          permission.canAskAgain && !failed
            ? "Allow camera"
            : !permission.canAskAgain
              ? "Open settings"
              : undefined
        }
        onAction={
          permission.canAskAgain && !failed
            ? askForPermission
            : !permission.canAskAgain
              ? openSettings
              : undefined
        }
        onClose={onCancel}
        title={
          failed
            ? "Camera unavailable"
            : permission.canAskAgain
              ? "Use your camera"
              : "Camera access is off"
        }
      >
        {failed
          ? "Camera access couldn't be requested. Close the scanner and try again."
          : permission.canAskAgain
            ? "Camera access is only used while this scanner is open."
            : "Allow camera access in system settings, then reopen the scanner."}
      </ScannerState>
    );
  }

  if (!active) return null;

  return (
    <View style={styles.root} testID={testID}>
      <View style={styles.heading}>
        <Text style={styles.title}>{title}</Text>
        <Text style={styles.message}>{instruction}</Text>
      </View>
      <View
        accessibilityLabel={`${title} camera preview`}
        accessibilityRole="image"
        style={styles.preview}
      >
        {previewActive ? (
          <CameraView
            barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
            facing="back"
            key={String(previewGeneration)}
            onBarcodeScanned={scan}
            onMountError={cameraError}
            style={StyleSheet.absoluteFill}
            testID={cameraTestID}
          />
        ) : (
          <View
            accessibilityLabel="Working"
            accessibilityRole="progressbar"
            accessibilityState={{ busy: paused }}
            style={styles.cameraPaused}
          >
            {!reduceMotion && paused ? (
              <ActivityIndicator
                accessibilityLabel="Working"
                color={wrenColors.gold}
                size="large"
              />
            ) : null}
            {paused ? <Text style={styles.working}>{pausedLabel}</Text> : null}
          </View>
        )}
        <View pointerEvents="none" style={styles.finder} />
      </View>
      {children}
    </View>
  );
}

function ScannerState({
  actionLabel,
  busy = false,
  children,
  onAction,
  onClose,
  title,
}: Readonly<{
  actionLabel?: string | undefined;
  busy?: boolean;
  children: ReactNode;
  onAction?: (() => void) | undefined;
  onClose: () => void;
  title: string;
}>) {
  return (
    <View
      accessibilityLiveRegion={busy ? "polite" : undefined}
      accessibilityState={{ busy }}
      style={styles.state}
    >
      {busy ? (
        <ActivityIndicator
          accessibilityLabel="Checking camera access"
          color={wrenColors.gold}
        />
      ) : null}
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.message}>{children}</Text>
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
  root: { gap: wrenSpace[3], width: "100%" },
  heading: { gap: wrenSpace[1] },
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
  working: { ...wrenTextStyles.small, color: wrenColors.textSecondary },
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
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: wrenSpace[3],
    width: "100%",
  },
  action: { flexGrow: 1, minWidth: 132 },
  state: { gap: wrenSpace[3], width: "100%" },
});
