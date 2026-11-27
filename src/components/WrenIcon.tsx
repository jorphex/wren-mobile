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
  "notifications",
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
 * Wren's core line family: rounded joins and a gentle rising sweep shared
 * with the bird mark. Every glyph keeps its familiar wallet meaning.
 */
const glyphs: Readonly<Record<WrenIconName, Glyph>> = {
  notifications: line(
    <>
      <Path d="M5 17h14l-2-3V9a5 5 0 0 0-10 0v5l-2 3Z" />
      <Path d="M10 20a2.5 2.5 0 0 0 4 0M12 3V2" />
    </>,
  ),
  account: line(
    <>
      <Circle cx={12} cy={8} r={3} />
      <Path d="M5 20v-2.5C5 14.5 7.5 13 12 13s7 1.5 7 4.5V20" />
    </>,
  ),
  wallet: line(
    <>
      <Path d="M19 7H6a3 3 0 0 1 0-6h11v4M3 4v14a3 3 0 0 0 3 3h13V7Z" />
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
      <Rect x={8} y={8} width={11} height={12} rx={2} />
      <Path d="M16 8V4H5v12h3" />
    </>,
  ),
  earn: line(
    <Path d="M12 21V11M12 14C6 14 4 9 4 5c5 0 8 3 8 7M12 10c0-4 3-7 8-7 0 5-3 8-8 8" />,
  ),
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
  receive: line(<Path d="M21 3C16 11 11 16 3 21M3 15v6h6" strokeWidth={2} />),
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
  send: line(<Path d="M3 21C8 13 13 8 21 3M15 3h6v6" strokeWidth={2} />),
  settings: line(
    <>
      <Path d="M4 6h5M13 6h7M4 12h10M18 12h2M4 18h2M10 18h10" />
      <Rect x={9} y={4} width={4} height={4} rx={0.5} />
      <Rect x={14} y={10} width={4} height={4} rx={0.5} />
      <Rect x={6} y={16} width={4} height={4} rx={0.5} />
    </>,
  ),
  network: line(
    <>
      <Circle cx={5} cy={12} r={2.5} />
      <Circle cx={18} cy={5} r={2.5} />
      <Circle cx={18} cy={19} r={2.5} />
      <Path d="M7.5 12H11V5h4.5M11 12v7h4.5" />
    </>,
  ),
  tokens: line(
    <>
      <Circle cx={10} cy={13} r={7.5} />
      <Path d="M9 5.5A7.5 7.5 0 0 1 21 12M10 9.5v7M7.5 12h5" />
    </>,
  ),
  pending: line(
    <>
      <Path d="M6 3h12M6 21h12M8 3c0 5 1 5.5 4 9-3 3.5-4 4-4 9M16 3c0 5-1 5.5-4 9 3 3.5 4 4 4 9" />
    </>,
  ),
  failed: line(
    <>
      <Circle cx={12} cy={12} r={8.5} />
      <Path d="m9 9 6 6m0-6-6 6" />
    </>,
  ),
  verified: line(
    <>
      <Path d="M12 3c3 2 5 2.5 8 3v5c0 5-3.5 8-8 10-4.5-2-8-5-8-10V6c3-.5 5-1 8-3Z" />
      <Path d="m8 12 3 3 5-6" />
    </>,
  ),
};

export function WrenIcon({
  color = wrenColors.textPrimary,
  name,
  size = 20,
  ...svgProps
}: WrenIconProps) {
  const glyph = glyphs[name];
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
      {...(glyph.fill ? {} : { strokeWidth: 1.7 })}
    >
      {glyph.content}
    </Svg>
  );
}

export { iconNames as wrenIconNames };
