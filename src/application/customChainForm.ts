import {
  canonicalizeEip155ChainId,
  canonicalizeHttpsUrl,
  createEvmChain,
  MAX_CHAIN_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_NAME_LENGTH,
  MAX_NATIVE_CURRENCY_SYMBOL_LENGTH,
  type EvmChainConfig,
} from "../domain/chain";

export type CustomChainFormField =
  | "chainNumber"
  | "name"
  | "currencyName"
  | "symbol"
  | "decimals"
  | "explorer"
  | "rpcUrl"
  | "form";

export interface CustomChainFormInput {
  readonly chainNumber: string;
  readonly name: string;
  readonly currencyName: string;
  readonly symbol: string;
  readonly decimals: string;
  readonly explorer: string;
  readonly rpcUrl: string;
  readonly testnet: boolean;
}

export type CustomChainFormResult =
  | Readonly<{ readonly ok: true; readonly chain: EvmChainConfig }>
  | Readonly<{
      readonly ok: false;
      readonly field: CustomChainFormField;
      readonly message: string;
    }>;

const invalid = (field: CustomChainFormField, message: string) =>
  Object.freeze({ ok: false as const, field, message });

const validText = (value: string, maximum: number): boolean => {
  const trimmed = value.trim();
  return trimmed.length > 0 && Array.from(trimmed).length <= maximum;
};

export function validateCustomChainForm(
  input: CustomChainFormInput,
): CustomChainFormResult {
  if (
    input.chainNumber.length === 0 ||
    input.chainNumber.length > 78 ||
    !/^[1-9][0-9]*$/u.test(input.chainNumber)
  ) {
    return invalid("chainNumber", "Enter a valid positive uint256 chain ID.");
  }
  try {
    canonicalizeEip155ChainId(`eip155:${input.chainNumber}`);
  } catch {
    return invalid("chainNumber", "Enter a valid positive uint256 chain ID.");
  }
  if (!validText(input.name, MAX_CHAIN_NAME_LENGTH)) {
    return invalid(
      "name",
      `Enter a network name up to ${MAX_CHAIN_NAME_LENGTH} characters.`,
    );
  }
  if (!validText(input.currencyName, MAX_NATIVE_CURRENCY_NAME_LENGTH)) {
    return invalid(
      "currencyName",
      `Enter a currency name up to ${MAX_NATIVE_CURRENCY_NAME_LENGTH} characters.`,
    );
  }
  if (!validText(input.symbol, MAX_NATIVE_CURRENCY_SYMBOL_LENGTH)) {
    return invalid(
      "symbol",
      `Enter a currency symbol up to ${MAX_NATIVE_CURRENCY_SYMBOL_LENGTH} characters.`,
    );
  }
  if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(input.decimals)) {
    return invalid("decimals", "Currency decimals must be between 0 and 255.");
  }
  const decimals = Number(input.decimals);
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) {
    return invalid("decimals", "Currency decimals must be between 0 and 255.");
  }
  const rpcUrl = input.rpcUrl.trim();
  try {
    canonicalizeHttpsUrl(rpcUrl);
  } catch {
    return invalid("rpcUrl", "Enter a valid HTTPS endpoint.");
  }
  const explorer = input.explorer.trim();
  if (explorer) {
    try {
      canonicalizeHttpsUrl(explorer);
    } catch {
      return invalid("explorer", "Enter a valid HTTPS explorer URL.");
    }
  }

  try {
    return Object.freeze({
      ok: true as const,
      chain: createEvmChain({
        id: `eip155:${input.chainNumber}`,
        name: input.name,
        nativeCurrency: {
          name: input.currencyName,
          symbol: input.symbol,
          decimals,
        },
        ...(explorer ? { explorer } : {}),
        rpcEndpoints: [{ id: "rpc-1", url: rpcUrl, enabled: true }],
        source: "custom",
        enabled: true,
        testnet: input.testnet,
      }),
    });
  } catch {
    return invalid(
      "form",
      "Network details contain unsupported characters or values.",
    );
  }
}
