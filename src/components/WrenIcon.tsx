import type { ReactNode } from "react";
import type { SvgProps } from "react-native-svg";
import Svg, { Circle, Path, Rect } from "react-native-svg";

import { wrenColors } from "../design/wren";

const iconNames = [
  "account",
  "activity",
  "clock",
  "sprout",
  "alert",
  "apps",
  "chevron-down",
  "chevron-left",
  "chevron-right",
  "chevron-up",
  "check",
  "close",
  "contacts",
  "control",
  "copy",
  "earn",
  "eye",
  "eye-off",
  "info",
  "key",
  "link",
  "menu",
  "network",
  "pause",
  "pending",
  "qr",
  "receive",
  "refresh",
  "search",
  "send",
  "settings",
  "tokens",
  "failed",
  "verified",
  "wallet",
] as const;

export type WrenIconName = (typeof iconNames)[number];

export type WrenIconProps = Readonly<
  Omit<SvgProps, "height" | "viewBox" | "width"> & {
    name: WrenIconName;
    size?: number;
    color?: string;
  }
>;

type Glyph = Readonly<{
  content: ReactNode;
  fill?: boolean;
  viewBox?: string;
}>;

const line = (content: ReactNode): Glyph => ({ content });

/**
 * Exact-path subset of Wren's desktop icon registry. Routine UI uses these
 * familiar symbols; the brand mark remains a separate asset.
 */
const glyphs: Readonly<
  Record<
    Exclude<
      WrenIconName,
      "network" | "tokens" | "pending" | "failed" | "verified"
    >,
    Glyph
  >
> = {
  account: line(
    <>
      <Circle cx={12} cy={8} r={3} />
      <Path d="M5 20v-2.5C5 14.5 7.5 13 12 13s7 1.5 7 4.5V20" />
      <Path d="M8 4h8" />
    </>,
  ),
  wallet: line(
    <>
      <Path d="M4 7.5h15.5v11H4a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2h12" />
      <Path d="M15 11h6v4h-6a2 2 0 0 1 0-4Z" />
      <Path d="M16.5 13h.5" />
    </>,
  ),
  clock: line(
    <>
      <Circle cx={12} cy={12} r={8.5} />
      <Path d="M12 6.5V12l3.5 2" />
    </>,
  ),
  sprout: line(
    <>
      <Path d="M12 21V11M12 14C5 14 4 8 4 5c6 0 8 3 8 7M12 10c0-5 4-7 8-7 0 5-2 8-8 8" />
    </>,
  ),
  activity: line(<Path d="M3 12h4l2-6 4 12 2-6h6" />),
  alert: line(
    <>
      <Path d="M12 3 21 20H3L12 3Z" />
      <Path d="M12 9v5M12 17.5v.5" />
    </>,
  ),
  apps: line(
    <>
      <Path d="M8 4v5M16 4v5M6 9h12v2c0 3.3-2.7 6-6 6s-6-2.7-6-6V9ZM12 17v3" />
      <Path d="M9 20h6" />
    </>,
  ),
  "chevron-down": line(<Path d="m6.5 9 5.5 5.5L17.5 9" />),
  "chevron-left": line(<Path d="m15 6.5-5.5 5.5 5.5 5.5" />),
  "chevron-right": line(<Path d="m9 6.5 5.5 5.5L9 17.5" />),
  "chevron-up": line(<Path d="m6.5 15 5.5-5.5 5.5 5.5" />),
  check: line(<Path d="m5.5 12.5 4 4L18.5 7" />),
  close: line(<Path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />),
  contacts: line(
    <>
      <Circle cx={9} cy={8} r={2.7} />
      <Path d="M3.5 19v-2c0-2.8 2-4.2 5.5-4.2s5.5 1.4 5.5 4.2v2" />
      <Path d="M15 6.2a2.5 2.5 0 0 1 0 4.8M16.5 13.2c2.7.4 4 1.8 4 4.3V19" />
    </>,
  ),
  control: line(
    <>
      <Circle cx={12} cy={12} r={8.5} />
      <Path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4" />
      <Circle cx={12} cy={12} r={2.5} />
    </>,
  ),
  copy: line(
    <>
      <Rect x={8} y={8} width={11} height={12} rx={1} />
      <Path d="M16 8V4H5v12h3" />
    </>,
  ),
  earn: {
    content: (
      <Path d="M2 18h16v1H2v-1Zm3-5h2v5H5v-5Zm4-4h2v9H9V9Zm4-5h2v14h-2V4Z" />
    ),
    fill: true,
    viewBox: "0 0 20 20",
  },
  eye: line(
    <>
      <Path d="M3 12s3-6 9-6 9 6 9 6-3 6-9 6-9-6-9-6Z" />
      <Circle cx={12} cy={12} r={2.5} />
    </>,
  ),
  "eye-off": line(
    <>
      <Path d="M4.7 7.9C3.6 9 3 10.2 3 12c0 0 3 6 9 6 1.5 0 2.8-.4 3.9-1" />
      <Path d="M8.2 6.7A9.6 9.6 0 0 1 12 6c6 0 9 6 9 6a12 12 0 0 1-2 2.8M9.8 9.8a3.1 3.1 0 0 0 4.4 4.4M4 4l16 16" />
    </>,
  ),
  info: line(
    <>
      <Circle cx={12} cy={12} r={9} />
      <Path d="M12 10.5v6M12 7.5v.5" />
    </>,
  ),
  key: line(
    <>
      <Circle cx={16.5} cy={7.5} r={3.5} />
      <Path d="m14 10-9.5 9.5M7.5 16.5l2 2M10.5 13.5l2 2" />
    </>,
  ),
  link: line(
    <>
      <Path d="M10 13.8a4 4 0 0 0 5.7.1l2.1-2.1a4 4 0 0 0-5.7-5.7l-1.2 1.2" />
      <Path d="M14 10.2a4 4 0 0 0-5.7-.1l-2.1 2.1a4 4 0 1 0 5.7 5.7l1.2-1.2" />
    </>,
  ),
  menu: line(<Path d="M5 12h.5M11.75 12h.5M18.5 12h.5" />),
  pause: line(<Path d="M8.5 6v12M15.5 6v12" />),
  qr: line(
    <>
      <Rect x={3} y={3} width={6} height={6} rx={0.5} />
      <Rect x={15} y={3} width={6} height={6} rx={0.5} />
      <Rect x={3} y={15} width={6} height={6} rx={0.5} />
      <Path d="M14 14h3v3h-3v-3ZM18 18h3v3h-3v-3ZM18 13h3M13 19v2" />
    </>,
  ),
  receive: line(<Path d="M18 6 6 18M6 9v9h9" />),
  refresh: line(
    <>
      <Path d="M20 7v5h-5" />
      <Path d="M18.5 15a7 7 0 1 1 .2-6.2L20 12" />
    </>,
  ),
  search: line(
    <>
      <Circle cx={10.5} cy={10.5} r={6.5} />
      <Path d="m15.2 15.2 4.3 4.3" />
    </>,
  ),
  send: line(<Path d="M5 19 19 5M10 5h9v9" />),
  settings: line(
    <>
      <Path d="M4 6h5M13 6h7M4 12h10M18 12h2M4 18h2M10 18h10" />
      <Rect x={9} y={4} width={4} height={4} rx={0.5} />
      <Rect x={14} y={10} width={4} height={4} rx={0.5} />
      <Rect x={6} y={16} width={4} height={4} rx={0.5} />
    </>,
  ),
};

const pixelGlyphs = {
  tokens: {
    compact: (
      <>
        <Path
          fillRule="evenodd"
          d="M5 1h6v1h2v2h2v8h-2v2h-2v1H5v-1H3v-2H1V4h2V2h2V1Zm1 2H5v1H4v1H3v6h1v1h1v1h6v-1h1v-1h1V5h-1V4h-1V3H6Z"
        />
        <Path d="M7 5h2v1h1v1h1v2h-1v1H9v1H7v-1H6V9H5V7h1V6h1V5Z" />
      </>
    ),
    regular: (
      <>
        <Path
          fillRule="evenodd"
          d="M6 2h8v1h2v1h1v2h1v8h-1v2h-1v1h-2v1H6v-1H4v-1H3v-2H2V6h1V4h1V3h2V2Zm1 2H6v1H5v2H4v6h1v2h1v1h8v-1h1v-2h1V7h-1V5h-1V4H7Z"
        />
        <Path d="M9 7h2v1h1v1h1v2h-1v1h-1v1H9v-1H8v-1H7V9h1V8h1V7Z" />
      </>
    ),
  },
  pending: {
    compact: (
      <Path d="M3 1h10v1H3V1Zm1 1h1v3h1v1h1v1h2V6h1V5h1V2h1v3h-1v2h-1v1h1v1h1v2h1v3h-1v-3h-1v-1h-1V9H6v1H5v1H4v3H3v-3h1V9h1V8H6V7H5V6H4V5H3V2h1Zm-1 12h10v1H3v-1Z" />
    ),
    regular: (
      <Path d="M4 2h12v1H4V2Zm1 1h1v4h1v1h1v1h4V8h1V7h1V3h1v4h-1v2h-1v1h-1v1h1v1h1v2h1v4h-1v-4h-1v-1h-1v-1H8v1H7v1H6v4H5v-4h1v-2h1v-1h1v-1H7V9H6V7H5V3Zm-1 15h12v1H4v-1Z" />
    ),
  },
  failed: {
    compact: (
      <Path d="M3 2h2v2h1v1h4V4h1V2h2v3h-1v1h-1v1h-1v2h1v1h1v1h1v3h-2v-2h-1v-1H6v1H5v2H3v-3h1v-1h1V9h1V7H5V6H4V5H3V2Z" />
    ),
    regular: (
      <Path d="M4 3h2v2h1v1h1v1h4V6h1V5h1V3h2v3h-1v1h-1v1h-1v1h-1v2h1v1h1v1h1v1h1v3h-2v-2h-1v-1h-1v-1H8v1H7v1H6v2H4v-3h1v-1h1v-1h1v-1h1V9H7V8H6V7H5V6H4V3Z" />
    ),
  },
  verified: {
    compact: (
      <>
        <Path
          fillRule="evenodd"
          d="M4 1h8v1h3v7h-1v2h-2v2h-1v2H5v-2H4v-2H2V9H1V2h3V1Zm1 2H3v6h1v1h2v2h1v1h2v-1h1v-2h2V9h1V3h-2V2H5v1Z"
        />
        <Path d="M4 7h1v2h2V8h1V7h1V6h2v2h-1v1H9v1H8v1H6v-1H5V9H4V7Z" />
      </>
    ),
    regular: (
      <>
        <Path
          fillRule="evenodd"
          d="M5 2h10v1h3v9h-1v3h-2v2h-2v2H7v-2H5v-2H3v-3H2V3h3V2Zm1 2H4v8h1v2h2v2h2v1h2v-1h2v-2h2v-2h1V4h-2V3H6v1Z"
        />
        <Path d="M6 9h1v2h2v-1h1V9h1V8h1V7h2v2h-1v1h-1v1h-1v1h-1v1H8v-1H7v-1H6V9Z" />
      </>
    ),
  },
} as const;

const networkCompact: Glyph = {
  content: (
    <Path d="M1 6h3v3H1V6Zm12-4h2v3h-2V2Zm0 10h2v3h-2v-3ZM4 7h3V4h6v1H8v3H4V7Zm3 1h1v5h5v1H7V8Z" />
  ),
  fill: true,
  viewBox: "0 0 16 16",
};

const networkRegular: Glyph = {
  content: (
    <Path d="M2 8h4v4H2V8Zm14-5h3v4h-3V3Zm0 11h3v4h-3v-4ZM6 9h4V6h6v1h-5v3H6V9Zm4 1h1v6h5v1h-6v-7Z" />
  ),
  fill: true,
  viewBox: "0 0 20 20",
};

export function WrenIcon({
  color = wrenColors.textPrimary,
  name,
  size = 20,
  ...svgProps
}: WrenIconProps) {
  const glyph =
    name === "network"
      ? size <= 16
        ? networkCompact
        : networkRegular
      : name === "tokens" ||
          name === "pending" ||
          name === "failed" ||
          name === "verified"
        ? {
            content:
              size <= 16
                ? pixelGlyphs[name].compact
                : pixelGlyphs[name].regular,
            fill: true,
            viewBox: size <= 16 ? "0 0 16 16" : "0 0 20 20",
          }
        : glyphs[name];

  return (
    <Svg
      {...svgProps}
      width={size}
      height={size}
      viewBox={glyph.viewBox ?? "0 0 24 24"}
      fill={glyph.fill ? color : "none"}
      stroke={glyph.fill ? "none" : color}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityRole={svgProps.accessibilityLabel ? "image" : undefined}
      {...(glyph.fill ? {} : { strokeWidth: 1.8 })}
    >
      {glyph.content}
    </Svg>
  );
}

export { iconNames as wrenIconNames };
