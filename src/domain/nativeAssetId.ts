import { canonicalizeEip155ChainId, type Eip155ChainId } from "./chain";

type NativeAssetId = `${Eip155ChainId}/native`;

class NativeAssetPriceValidationError extends Error {
  constructor() {
    super("Invalid native asset price result");
    this.name = "NativeAssetPriceValidationError";
  }
}

export function nativeAssetId(chainId: unknown): NativeAssetId {
  if (typeof chainId !== "string" || chainId.length > 64) {
    throw new NativeAssetPriceValidationError();
  }
  try {
    return `${canonicalizeEip155ChainId(chainId)}/native`;
  } catch {
    throw new NativeAssetPriceValidationError();
  }
}
