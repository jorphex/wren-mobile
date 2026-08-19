import type { SvgProps } from "react-native-svg";
import Svg, { Circle, G, Path } from "react-native-svg";

export type WrenMarkProps = Readonly<
  Omit<SvgProps, "height" | "viewBox" | "width"> & {
    size?: number;
  }
>;

/** The deterministic Wren brand master, rendered from asset/brand/wren-mark.svg. */
export function WrenMark({ size = 24, ...svgProps }: WrenMarkProps) {
  return (
    <Svg
      {...svgProps}
      width={size}
      height={size}
      viewBox="0 0 1000 1000"
      accessibilityRole={svgProps.accessibilityLabel ? "image" : undefined}
    >
      <G transform="translate(-8 -51)">
        <Path
          d="M170 397 223 377c27-36 63-54 104-54 63 0 105 37 159 87 55 51 107 95 149 117 30 16 50 10 71-16 25-31 53-89 86-158l14-25h59l-84 265c-27 71-90 126-160 153-74 28-149 18-207-30-59-47-92-124-122-195l-64-100Z"
          fill="#C07B45"
        />
        <Path
          d="M228 421c26-16 50-13 72 4 40 33 50 99 89 155 43 62 111 92 176 94 60 2 120-17 167-52 14-10 30-21 49-29-35 75-90 126-160 153-74 28-149 18-207-30-59-47-92-124-122-195Z"
          fill="#F0DEC0"
        />
        <Path
          d="M365 486c50-31 115-25 169 3 64 33 119 83 198 133-52 30-114 54-167 52-78-3-146-45-181-111-15-28-25-57-19-77Z"
          fill="#5A3A22"
        />
        <Circle cx={280} cy={393} r={16} fill="#3A2414" />
      </G>
    </Svg>
  );
}
