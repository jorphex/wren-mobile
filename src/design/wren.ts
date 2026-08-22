import { useSyncExternalStore } from "react";
import { AccessibilityInfo, useWindowDimensions } from "react-native";
import type { TextStyle, ViewStyle } from "react-native";

/**
 * The dark-native Wren palette. These values mirror the current desktop
 * implementation, while the role names keep mobile surfaces purposeful.
 */
export const wrenColors = {
  canvas: "#090C0A",
  walletCanvas: "#070907",
  subtle: "#0E1210",
  elevated: "#141A16",
  panel: "#171D19",
  panelStrong: "#1D251F",
  card: "#0F1410",
  hover: "#1A211C",
  active: "#202A23",
  inset: "#070A08",
  overlay: "#0C100E",
  borderSubtle: "#2B352D",
  border: "#3D493F",
  borderStrong: "#5A695C",
  textPrimary: "#F2F4EF",
  textSecondary: "#D0D6CE",
  textTertiary: "#A9B3AA",
  textMuted: "#89958B",
  textDisabled: "#6E796F",
  textInverse: "#12150F",
  gold: "#A68A61",
  goldHover: "#B79A70",
  goldActive: "#947953",
  goldSoft: "#29231B",
  moss: "#87A880",
  mossHover: "#98BA90",
  mossActive: "#75956F",
  mossSoft: "#172219",
  mossBorder: "#456145",
  success: "#8FB687",
  successSoft: "#152318",
  warning: "#DDB467",
  warningSoft: "#281F12",
  warningBorder: "#66502A",
  danger: "#DF8377",
  dangerSoft: "#2A1716",
  dangerActive: "#351C1A",
  info: "#8AB5C7",
  infoSoft: "#142128",
  focus: "#BFA77E",
  chainEthereum: "#7185C2",
  chainOptimism: "#BD5D62",
  chainGnosis: "#5F806F",
  chainPolygon: "#8872B8",
  chainBase: "#5877C6",
  chainArbitrum: "#5689BA",
  chainKatana: "#9B8B61",
  chainTestnet: "#B39A64",
  chainCustom: "#707A72",
} as const;

export const wrenSpace = {
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
} as const;

/** Minimum dimensions for controls that perform an action. */
export const wrenTargets = {
  action: 48,
  input: 52,
} as const;

export const wrenTextScale = {
  large: 1.35,
  extraLarge: 1.4,
} as const;

export const wrenRadii = {
  input: 0,
  sm: 5,
  control: 5,
  /** Desktop's 8 dp emphasized card and sheet edge. */
  emphasized: 8,
  /** @deprecated Prefer the role-based control radius. */
  md: 5,
  /** @deprecated Prefer the role-based emphasized radius. */
  lg: 8,
  /** @deprecated Prefer the role-based emphasized radius. */
  xl: 8,
  pill: 999,
} as const;

export const wrenType = {
  display: 32,
  title: 24,
  heading: 20,
  sheetTitle: 18,
  body: 15,
  control: 14,
  small: 13,
  caption: 12,
  tabTitle: 28,
} as const;

export const wrenLineHeights = {
  display: 38,
  title: 30,
  heading: 25,
  sheetTitle: 25,
  body: 21,
  control: 19,
  small: 18,
  caption: 16,
  mono: 17,
  tabTitle: 34,
} as const;

/**
 * Static instances baked from desktop Wren's exact font masters. Body uses
 * Recursive CASL .03; display hierarchy uses CASL .28. React Native must not
 * synthesize weight from a single font file.
 */
export const wrenFonts = {
  uiRegular: "RecursiveBody_400Regular",
  uiMedium: "RecursiveBody_500Medium",
  uiSemibold: "RecursiveBody_600SemiBold",
  uiBold: "RecursiveBody_700Bold",
  uiHeadingSemibold: "RecursiveHeading_600SemiBold",
  uiHeadingBold: "RecursiveHeading_700Bold",
  monoRegular: "FiraCodeDesktop_400Regular",
  monoMedium: "FiraCodeDesktop_500Medium",
  monoSemibold: "FiraCodeDesktop_600SemiBold",
} as const;

export const wrenTextStyles = {
  display: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: wrenType.display,
    letterSpacing: -0.32,
    lineHeight: wrenLineHeights.display,
  },
  title: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: wrenType.title,
    letterSpacing: -0.24,
    lineHeight: wrenLineHeights.title,
  },
  heading: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: wrenType.heading,
    letterSpacing: -0.16,
    lineHeight: wrenLineHeights.heading,
  },
  body: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: wrenType.body,
    lineHeight: wrenLineHeights.body,
  },
  small: {
    color: wrenColors.textSecondary,
    fontFamily: wrenFonts.uiRegular,
    fontSize: wrenType.small,
    lineHeight: wrenLineHeights.small,
  },
  caption: {
    color: wrenColors.textMuted,
    fontFamily: wrenFonts.uiMedium,
    fontSize: wrenType.caption,
    lineHeight: wrenLineHeights.caption,
  },
  mono: {
    color: wrenColors.textTertiary,
    fontFamily: wrenFonts.monoRegular,
    fontSize: wrenType.caption,
    lineHeight: wrenLineHeights.mono,
  },
} as const satisfies Record<string, TextStyle>;

/**
 * Native approximations of the desktop's matte control depth. Use sparingly:
 * a wallet ledger should read as a continuous surface, not a stack of cards.
 */
export const wrenShadows = {
  control: {
    elevation: 2,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.28,
    shadowRadius: 4,
  },
  raised: {
    elevation: 4,
    shadowColor: "#000000",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 18,
  },
} as const satisfies Record<string, ViewStyle>;

/** Whole-surface state for a current row; never replace it with a rail or checkmark. */
export const wrenSelectedSurface = {
  backgroundColor: wrenColors.mossSoft,
  borderColor: wrenColors.mossBorder,
  borderRadius: wrenRadii.control,
  borderWidth: 1,
} as const satisfies ViewStyle;

export const wrenMotion = {
  fast: 120,
  standard: 180,
  slow: 240,
  /** Deliberate route atmosphere transition; never run before preference resolves. */
  page: 260,
} as const;

/**
 * A layout, rather than font-size, decision for routes with trailing actions
 * or dense facts. Text continues to scale natively; consumers stack their
 * affordances before they can collide at common large-text settings.
 */
export function useWrenLargeTextLayout(): boolean {
  const { fontScale } = useWindowDimensions();
  return fontScale >= wrenTextScale.large;
}

let reduceMotion = true;
let reduceMotionSubscription:
  ReturnType<typeof AccessibilityInfo.addEventListener> | undefined;
let reduceMotionQueryVersion = 0;
const reduceMotionSubscribers = new Set<() => void>();

function publishReducedMotion(nextValue: boolean) {
  if (reduceMotion === nextValue) return;
  reduceMotion = nextValue;
  for (const notify of reduceMotionSubscribers) notify();
}

function beginReducedMotionObservation() {
  const queryVersion = ++reduceMotionQueryVersion;
  const publishObservedValue = (enabled: boolean) => {
    if (
      reduceMotionSubscribers.size > 0 &&
      queryVersion === reduceMotionQueryVersion
    ) {
      publishReducedMotion(enabled);
    }
  };
  reduceMotionSubscription = AccessibilityInfo.addEventListener(
    "reduceMotionChanged",
    publishObservedValue,
  );
  void AccessibilityInfo.isReduceMotionEnabled()
    .then((enabled) => {
      publishObservedValue(enabled);
    })
    .catch(() => {
      publishObservedValue(true);
    });
}

function subscribeReducedMotion(notify: () => void) {
  reduceMotionSubscribers.add(notify);
  if (reduceMotionSubscribers.size === 1) beginReducedMotionObservation();

  return () => {
    reduceMotionSubscribers.delete(notify);
    if (reduceMotionSubscribers.size !== 0) return;

    reduceMotionQueryVersion += 1;
    reduceMotionSubscription?.remove();
    reduceMotionSubscription = undefined;
    publishReducedMotion(true);
  };
}

function getReducedMotionSnapshot() {
  return reduceMotion;
}

/**
 * Keeps visual motion aligned with the system preference on both supported
 * native platforms. Until the asynchronous native value is known, default to
 * reduced motion so loading cannot introduce an unexpected transition. A
 * shared external store holds only one native subscription while needed.
 */
export function useWrenReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeReducedMotion,
    getReducedMotionSnapshot,
    getReducedMotionSnapshot,
  );
}
