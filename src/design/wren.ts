import { useSyncExternalStore } from "react";
import { AccessibilityInfo, useWindowDimensions } from "react-native";
import type { TextStyle, ViewStyle } from "react-native";

/**
 * Desktop's dark Wren palette, with the approved mobile surface construction.
 * Color roles follow resources/base.styl at Desktop 2bc9212e.
 */
export const wrenColors = {
  walletCanvas: "#070907",
  subtle: "#0E1210",
  elevated: "#141A16",
  panel: "#171D19",
  panelStrong: "#1D251F",
  card: "#171D19",
  hover: "#1A211C",
  active: "#202A23",
  inset: "#070A08",
  overlay: "#0C100E",
  borderSubtle: "rgba(150, 182, 150, 0.10)",
  border: "#3D493F",
  borderStrong: "#5A695C",
  textPrimary: "#F2F4EF",
  textSecondary: "#D0D6CE",
  textTertiary: "#A9B3AA",
  textMuted: "#89958B",
  textDisabled: "#6E796F",
  // One RGB step darker than Desktop inverse ink for pressed-gold contrast.
  textInverse: "#11140E",
  textSelection: "rgba(242, 244, 239, 0.20)",
  gold: "#A68A61",
  goldHover: "#B79A70",
  goldActive: "#947953",
  goldSoft: "rgba(166, 138, 97, 0.075)",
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
  bevelLight: "#39453C",
  bevelDark: "#171E19",
  bevelDeep: "#050806",
  sunkenEdge: "#020403",
  sunkenLift: "#2B352D",
  separator: "rgba(150, 182, 150, 0.10)",
  selectionInset: "#29231B",
  selectionInsetBorder: "#947953",
  /* Transparent collections let the canvas atmosphere show through untouched
     with a quiet sage edge and subtle top sheen. */
  filmFrame: "transparent",
  filmFrameBorder: "rgba(150, 182, 150, 0.16)",
  filmFrameSpecular: "rgba(255, 255, 255, 0.05)",
  primaryBevelDeep: "#513E28",
  primaryBevelLight: "#B79A70",
  primaryBevelDark: "#816A47",
  dangerBevelDeep: "#160706",
  dangerBevelDark: "#5B2D29",
  shadow: "#000000",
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
  large: 1.25,
  extraLarge: 1.4,
} as const;

export function wrenTabBarContentHeight(fontScale: number): number {
  const target =
    fontScale >= wrenTextScale.extraLarge ? 64 : wrenTargets.action;
  const labelHeight = Math.ceil(16 * Math.max(fontScale, 1));
  return Math.max(target + 8, 36 + labelHeight + 8);
}

export const wrenRadii = {
  checkbox: 4,
  input: 7,
  chip: 7,
  icon: 7,
  sm: 10,
  control: 7,
  /** Perch's bounded review, position, form, and sheet edge. */
  emphasized: 10,
  pill: 999,
} as const;

export const wrenType = {
  display: 32,
  /** Exact figures anchor the overview; the existing privacy control masks them. */
  balance: 32,
  title: 22,
  heading: 18,
  sheetTitle: 18,
  body: 14,
  control: 14,
  small: 12,
  caption: 12,
  tabTitle: 28,
} as const;

export const wrenLineHeights = {
  display: 38,
  balance: 40,
  title: 28,
  heading: 23,
  sheetTitle: 25,
  body: 20,
  control: 19,
  small: 17,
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
  balance: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.monoMedium,
    fontSize: wrenType.balance,
    letterSpacing: -1.1,
    lineHeight: wrenLineHeights.balance,
  },
  title: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingBold,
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
  sheetTitle: {
    color: wrenColors.textPrimary,
    fontFamily: wrenFonts.uiHeadingSemibold,
    fontSize: wrenType.sheetTitle,
    letterSpacing: -0.1,
    lineHeight: wrenLineHeights.sheetTitle,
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
 * Native approximations of Perch's matte control depth. Only direct actions
 * are raised; passive content and continuous collections stay flat.
 */
export const wrenShadows = {
  frame: {
    elevation: 0,
    shadowColor: wrenColors.shadow,
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0,
    shadowRadius: 0,
  },
  control: {
    elevation: 1,
    shadowColor: wrenColors.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.18,
    shadowRadius: 4,
  },
  raised: {
    elevation: 4,
    shadowColor: wrenColors.shadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.22,
    shadowRadius: 18,
  },
} as const satisfies Record<string, ViewStyle>;

/**
 * Hard-edged depth shared by Perch's direct controls. The light edge stays on
 * top/left and the dark edge on
 * bottom/right so a press can move the face without changing its meaning.
 */
export const wrenBevels = {
  neutral: {
    backgroundColor: wrenColors.elevated,
    borderBottomColor: wrenColors.bevelDeep,
    borderLeftColor: wrenColors.bevelLight,
    borderRightColor: wrenColors.bevelDark,
    borderTopColor: wrenColors.bevelLight,
    borderWidth: 1,
  },
  primary: {
    backgroundColor: wrenColors.gold,
    borderBottomColor: wrenColors.primaryBevelDeep,
    borderLeftColor: wrenColors.primaryBevelLight,
    borderRightColor: wrenColors.primaryBevelDark,
    borderTopColor: wrenColors.primaryBevelLight,
    borderWidth: 1,
  },
  danger: {
    backgroundColor: wrenColors.dangerSoft,
    borderBottomColor: wrenColors.dangerBevelDeep,
    borderLeftColor: wrenColors.danger,
    borderRightColor: wrenColors.dangerBevelDark,
    borderTopColor: wrenColors.danger,
    borderWidth: 1,
  },
  sunken: {
    backgroundColor: wrenColors.inset,
    borderBottomColor: wrenColors.sunkenLift,
    borderBottomWidth: 1,
    borderLeftColor: wrenColors.sunkenEdge,
    borderLeftWidth: 1,
    borderRightColor: wrenColors.sunkenLift,
    borderRightWidth: 1,
    borderTopColor: wrenColors.sunkenEdge,
    borderTopWidth: 1,
  },
} as const satisfies Record<string, ViewStyle>;

/** Directional edges reserved for controls that can actually be pressed. */
export const wrenTactileBevels = {
  neutral: {
    ...wrenBevels.neutral,
    borderWidth: 1,
  },
  primary: {
    ...wrenBevels.primary,
    borderWidth: 1,
  },
  danger: {
    ...wrenBevels.danger,
    borderWidth: 1,
  },
} as const satisfies Record<string, ViewStyle>;

/** Inverted edges make a pressed control read as physically depressed. */
export const wrenPressedBevels = {
  neutral: {
    borderBottomColor: wrenColors.bevelLight,
    borderLeftColor: wrenColors.bevelDeep,
    borderRightColor: wrenColors.bevelLight,
    borderTopColor: wrenColors.bevelDeep,
  },
  primary: {
    borderBottomColor: wrenColors.primaryBevelLight,
    borderLeftColor: wrenColors.primaryBevelDeep,
    borderRightColor: wrenColors.primaryBevelLight,
    borderTopColor: wrenColors.primaryBevelDeep,
  },
  danger: {
    borderBottomColor: wrenColors.danger,
    borderLeftColor: wrenColors.dangerBevelDeep,
    borderRightColor: wrenColors.danger,
    borderTopColor: wrenColors.dangerBevelDeep,
  },
} as const satisfies Record<string, ViewStyle>;

/** Persistent choices are inset, never raised like an unpressed action. */
export const wrenSelectionInset = {
  ...wrenBevels.sunken,
  backgroundColor: wrenColors.selectionInset,
  borderBottomColor: wrenColors.selectionInsetBorder,
  borderLeftColor: wrenColors.selectionInsetBorder,
  borderRightColor: wrenColors.selectionInsetBorder,
  borderTopColor: wrenColors.selectionInsetBorder,
  elevation: 0,
  shadowOpacity: 0,
} as const satisfies ViewStyle;

/** Whole-surface state for a current row; never replace it with a rail or checkmark. */
export const wrenSelectedSurface = {
  backgroundColor: wrenColors.goldSoft,
} as const satisfies ViewStyle;

export const wrenMotion = {
  tactile: 90,
  fast: 120,
  standard: 180,
  slow: 240,
  /** Reserved for deliberate route atmosphere transitions. */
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
