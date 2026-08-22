import { encode } from "uqr";

export const QR_QUIET_ZONE_MODULES = 4;

/** Returns a dp size whose rasterized physical width has an integral module pitch. */
export function qrDisplaySizeForPixelRatio(
  moduleCount: number,
  maxSizeDp: number,
  pixelRatio: number,
): number {
  const maxPhysicalPixels = Math.max(
    moduleCount,
    Math.floor(maxSizeDp * pixelRatio),
  );
  const modulePixelPitch = Math.max(
    1,
    Math.floor(maxPhysicalPixels / moduleCount),
  );
  return (moduleCount * modulePixelPitch) / pixelRatio;
}

export function createQrMatrix(value: string) {
  return encode(value, {
    border: QR_QUIET_ZONE_MODULES,
    boostEcc: true,
    ecc: "M",
  });
}
