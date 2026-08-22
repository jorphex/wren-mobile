import { useMemo } from "react";
import { PixelRatio } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import { createQrMatrix, qrDisplaySizeForPixelRatio } from "./qrCode";

function matrixPath(data: readonly (readonly boolean[])[]): string {
  return data
    .flatMap((row, y) => {
      const runs: string[] = [];
      let start = -1;
      row.forEach((dark, x) => {
        if (dark && start === -1) start = x;
        if (start !== -1 && (!dark || x === row.length - 1)) {
          const end = dark && x === row.length - 1 ? x + 1 : x;
          const width = end - start;
          runs.push(`M${start} ${y}h${width}v1h-${width}z`);
          start = -1;
        }
      });
      return runs;
    })
    .join("");
}

export function WrenQrCode({
  label,
  maxSize,
  value,
}: {
  readonly label: string;
  readonly maxSize: number;
  readonly value: string;
}) {
  const qr = useMemo(() => createQrMatrix(value), [value]);
  const path = useMemo(() => matrixPath(qr.data), [qr.data]);
  const size = qrDisplaySizeForPixelRatio(qr.size, maxSize, PixelRatio.get());
  return (
    <Svg
      accessibilityLabel={label}
      accessibilityRole="image"
      height={size}
      viewBox={`0 0 ${qr.size} ${qr.size}`}
      width={size}
    >
      <Rect fill="#E8ECE6" height={qr.size} width={qr.size} />
      <Path d={path} fill="#090C0A" />
    </Svg>
  );
}
