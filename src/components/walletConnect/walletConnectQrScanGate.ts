import { parseUri } from "@walletconnect/utils";

const WALLETCONNECT_TOPIC = /^[0-9a-f]{64}$/;
const WALLETCONNECT_SYMMETRIC_KEY = /^[0-9a-f]{64}$/;

/** Matches the transport boundary while keeping untrusted QR payloads bounded. */
export const MAX_WALLETCONNECT_PAIRING_URI_LENGTH = 4096;

export function normalizeWalletConnectPairingUri(
  candidate: string,
): string | undefined {
  if (
    typeof candidate !== "string" ||
    candidate.length === 0 ||
    candidate.length > MAX_WALLETCONNECT_PAIRING_URI_LENGTH
  ) {
    return undefined;
  }
  const uri = candidate.trim();
  if (uri.length === 0 || !uri.startsWith("wc:")) {
    return undefined;
  }

  try {
    const parsed = parseUri(uri);
    if (
      parsed.version !== 2 ||
      !WALLETCONNECT_TOPIC.test(parsed.topic) ||
      !parsed.symKey ||
      !WALLETCONNECT_SYMMETRIC_KEY.test(parsed.symKey) ||
      !parsed.relay.protocol
    ) {
      return undefined;
    }
  } catch {
    return undefined;
  }

  return uri;
}

export type WalletConnectQrScanAdmission =
  | Readonly<{ kind: "accepted"; token: number; uri: string }>
  | Readonly<{ kind: "busy" }>
  | Readonly<{ kind: "invalid" }>;

/**
 * Synchronously fences noisy native scan callbacks. Reset also invalidates an
 * outstanding async handoff, so a hidden/backgrounded scanner cannot mutate UI.
 */
export function createWalletConnectQrScanGate() {
  let generation = 0;
  let busy = false;

  return Object.freeze({
    begin(candidate: string): WalletConnectQrScanAdmission {
      if (busy) return Object.freeze({ kind: "busy" });

      const uri = normalizeWalletConnectPairingUri(candidate);
      if (!uri) return Object.freeze({ kind: "invalid" });

      busy = true;
      generation += 1;
      return Object.freeze({ kind: "accepted", token: generation, uri });
    },
    isCurrent(token: number) {
      return busy && token === generation;
    },
    reset() {
      generation += 1;
      busy = false;
    },
  });
}
