import type { WalletConnectSessionView } from "../../adapters/walletConnect/client";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";

export interface WalletConnectSessionPermissionPresentation {
  readonly account: string;
  readonly expires: string;
  readonly methods: string;
  readonly networks: string;
}

/** Presentation only: session grants and session authority stay in the transport. */
export function presentWalletConnectSessionPermissions(
  session: WalletConnectSessionView,
  configuredChains: readonly EvmChainConfig[],
): WalletConnectSessionPermissionPresentation {
  const names = new Map<string, string>(
    configuredChains.map((chain) => [
      chain.id,
      networkPresentationName(chain.id, chain.name),
    ]),
  );
  if (!session.permissionsAvailable) {
    return Object.freeze({
      account: "Not reported",
      expires: formatWalletConnectSessionExpiry(session.expiresAt),
      methods: "Not reported",
      networks: "Not reported",
    });
  }
  return Object.freeze({
    account:
      session.accountAvailability === "multiple"
        ? "Multiple accounts"
        : session.accountAvailability === "single" && session.accountAddress
          ? session.accountAddress
          : "Not reported",
    expires: formatWalletConnectSessionExpiry(session.expiresAt),
    methods: session.methods.join(", ") || "None",
    networks:
      session.chains.map((chain) => names.get(chain) ?? chain).join(", ") ||
      "None",
  });
}

export function formatWalletConnectSessionExpiry(
  expiresAt: number | null,
): string {
  if (!Number.isSafeInteger(expiresAt) || !expiresAt || expiresAt <= 0) {
    return "Not reported";
  }
  const value = new Date(expiresAt * 1_000);
  if (Number.isNaN(value.getTime())) return "Not reported";
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(value);
  } catch {
    return "Not reported";
  }
}
