import type { WalletConnectSessionView } from "../../adapters/walletConnect/client";
import type { EvmChainConfig } from "../../domain/chain";
import { networkPresentationName } from "../../design/networkPresentation";
import { presentWalletConnectMethods } from "./proposalPresentation";

const MAX_REQUESTER_LABEL_LENGTH = 80;
const MAX_REQUESTER_URL_LENGTH = 160;
const MAX_REQUESTER_DESCRIPTION_LENGTH = 240;
const UNSAFE_DISPLAY_CHARACTERS =
  /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu;

export interface WalletConnectSessionPermissionPresentation {
  readonly account: string;
  readonly expires: string;
  readonly methods: string;
  readonly networks: string;
}

export interface WalletConnectRequesterPresentation {
  readonly label: string;
  readonly url: string | null;
}

export interface WalletConnectProposalPresentation extends WalletConnectRequesterPresentation {
  readonly description: string | null;
}

/** Bounds untrusted WalletConnect metadata before it reaches native text UI. */
export function presentWalletConnectRequester(
  requester: Readonly<{
    readonly label: string;
    readonly url: string | null;
  }>,
): WalletConnectRequesterPresentation {
  const label = sanitizeWalletConnectDisplayText(
    requester.label,
    MAX_REQUESTER_LABEL_LENGTH,
  );
  const url = sanitizeWalletConnectDisplayText(
    requester.url ?? "",
    MAX_REQUESTER_URL_LENGTH,
  );
  return Object.freeze({
    label: label || "Unknown app",
    url: url || null,
  });
}

/** Bounds every untrusted requester string used by the pre-consent sheet. */
export function presentWalletConnectProposal(
  proposal: Readonly<{
    readonly name: string;
    readonly url: string;
    readonly description: string;
  }>,
): WalletConnectProposalPresentation {
  const requester = presentWalletConnectRequester({
    label: proposal.name,
    url: proposal.url,
  });
  const description = sanitizeWalletConnectDisplayText(
    proposal.description,
    MAX_REQUESTER_DESCRIPTION_LENGTH,
  );
  return Object.freeze({
    ...requester,
    description: description || null,
  });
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
    methods: presentWalletConnectMethods(session.methods),
    networks:
      session.chains.map((chain) => names.get(chain) ?? chain).join(", ") ||
      "None",
  });
}

function sanitizeWalletConnectDisplayText(
  value: string,
  limit: number,
): string {
  return value
    .replace(UNSAFE_DISPLAY_CHARACTERS, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, limit);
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
