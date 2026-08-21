export type AssetMarkArtwork =
  | "aave"
  | "base-yvusdc-h"
  | "dai"
  | "ethereum"
  | "ethereum-ybold"
  | "ethereum-yvusd"
  | "ethereum-yvusds-1"
  | "ethereum-yvweth-1"
  | "katana-yvvbeth"
  | "katana-yvvbusdc"
  | "katana-yvvbusdt"
  | "steth"
  | "usdt"
  | "wbtc"
  | "weth";

export interface AssetIdentityMark {
  readonly background: string;
  readonly accent: string;
  readonly foreground: string;
  readonly glyph: string;
  readonly rotation: `${number}deg`;
}

const IDENTITY_PALETTES = Object.freeze([
  Object.freeze({ background: "#2775CA", accent: "#8EC5FF", foreground: "#FFFFFF" }),
  Object.freeze({ background: "#6E45E2", accent: "#C6B7FF", foreground: "#FFFFFF" }),
  Object.freeze({ background: "#0E8A72", accent: "#85DEC9", foreground: "#FFFFFF" }),
  Object.freeze({ background: "#B04B65", accent: "#FFC2D0", foreground: "#FFFFFF" }),
  Object.freeze({ background: "#B56A14", accent: "#FFD094", foreground: "#FFFFFF" }),
  Object.freeze({ background: "#315C96", accent: "#A9C9F5", foreground: "#FFFFFF" }),
]);

const ETHEREUM_MAINNET_ARTWORK = Object.freeze<
  Record<string, Exclude<AssetMarkArtwork, "ethereum">>
>({
  "0x2260fac5e5542a773aa44fbcfedf7c193bc2c599": "wbtc",
  "0x6b175474e89094c44da98b954eedeac495271d0f": "dai",
  "0x7fc66500c84a76ad7e9c93437bfc5ac33e2ddae9": "aave",
  "0xae7ab96520de3a18e5e111b5eaab095312d7fe84": "steth",
  "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2": "weth",
  "0xdac17f958d2ee523a2206206994597c13d831ec7": "usdt",
});

const DESKTOP_ARTWORK = Object.freeze<Record<string, AssetMarkArtwork>>({
  "eip155:1/erc20:0x182863131f9a4630ff9e27830d945b1413e347e8":
    "ethereum-yvusds-1",
  "eip155:1/erc20:0x23346b04a7f55b8760e5860aa5a77383d63491cd": "ethereum-ybold",
  "eip155:1/erc20:0x6440f144b7e50d6a8439336510312d2f54beb01d": "ethereum-ybold",
  "eip155:1/erc20:0x696d02db93291651ed510704c9b286841d506987": "ethereum-yvusd",
  "eip155:1/erc20:0x9f4330700a36b29952869fac9b33f45eedd8a3d8": "ethereum-ybold",
  "eip155:1/erc20:0xaaafea48472f77563961cdb53291dedfb46f9040": "ethereum-yvusd",
  "eip155:1/erc20:0xc56413869c6cdf96496f2b1ef801fedbdfa7ddb0":
    "ethereum-yvweth-1",
  "eip155:1/erc20:0xdc035d45d973e3ec169d2276ddab16f1e407384f":
    "ethereum-yvusds-1",
  "eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913":
    "base-yvusdc-h",
  "eip155:8453/erc20:0xc3bd0a2193c8f027b82dde3611d18589ef3f62a9":
    "base-yvusdc-h",
  "eip155:747474/erc20:0x203a662b0bd271a6ed5a60edfbd04bfce608fd36":
    "katana-yvvbusdc",
  "eip155:747474/erc20:0x2dca96907fde857dd3d816880a0df407eeb2d2f2":
    "katana-yvvbusdt",
  "eip155:747474/erc20:0x80c34bd3a3569e126e7055831036aa7b212cb159":
    "katana-yvvbusdc",
  "eip155:747474/erc20:0x9a6bd7b6fd5c4f87eb66356441502fc7dcdd185b":
    "katana-yvvbusdt",
  "eip155:747474/erc20:0xe007ca01894c863d7898045ed5a3b4abf0b18f37":
    "katana-yvvbeth",
  "eip155:747474/erc20:0xee7d8bcfb72bc1880d0cf19822eb0a2e6577ab62":
    "katana-yvvbeth",
});

const ETHER_NATIVE_CHAINS = new Set([
  "eip155:1",
  "eip155:10",
  "eip155:8453",
  "eip155:42161",
  "eip155:747474",
  "eip155:84532",
  "eip155:11155111",
  "eip155:11155420",
]);

/**
 * Resolves presentation artwork only from canonical asset identity. A token
 * symbol never selects branded artwork, so a custom token cannot impersonate
 * a recognized asset by borrowing its label.
 */
export function resolveAssetMarkArtwork({
  chainId,
  contractAddress,
  native = false,
  symbol,
}: {
  readonly chainId: string;
  readonly contractAddress?: string;
  readonly native?: boolean;
  readonly symbol: string;
}): AssetMarkArtwork | undefined {
  if (native) {
    return ETHER_NATIVE_CHAINS.has(chainId) ? "ethereum" : undefined;
  }
  if (typeof contractAddress !== "string") {
    return undefined;
  }
  const address = contractAddress.toLowerCase();
  return (
    DESKTOP_ARTWORK[`${chainId}/erc20:${address}`] ??
    (chainId === "eip155:1" ? ETHEREUM_MAINNET_ARTWORK[address] : undefined)
  );
}

/**
 * Gives every exact contract a stable local mark when reviewed artwork is not
 * bundled. The contract, not the reported symbol, selects its color/geometry;
 * no network request is made while rendering a wallet.
 */
export function createAssetIdentityMark(
  contractAddress: string | undefined,
  symbol: string,
): AssetIdentityMark | undefined {
  if (
    typeof contractAddress !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(contractAddress)
  ) {
    return undefined;
  }
  const hex = contractAddress.slice(2).toLowerCase();
  let fingerprint = 0;
  for (let index = 0; index < hex.length; index += 2) {
    fingerprint = (fingerprint * 131 + Number.parseInt(hex.slice(index, index + 2), 16)) >>> 0;
  }
  const palette = IDENTITY_PALETTES[fingerprint % IDENTITY_PALETTES.length]!;
  const glyph = Array.from(symbol.trim())
    .filter((character) => /[0-9A-Za-z]/.test(character))
    .slice(0, 2)
    .join("")
    .toUpperCase() || "?";
  return Object.freeze({
    ...palette,
    glyph,
    rotation: `${fingerprint % 180}deg`,
  });
}
