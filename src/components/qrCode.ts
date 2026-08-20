import { encode } from "uqr";

export const QR_QUIET_ZONE_MODULES = 4;

export function createQrMatrix(value: string) {
  return encode(value, {
    border: QR_QUIET_ZONE_MODULES,
    boostEcc: true,
    ecc: "M",
  });
}
