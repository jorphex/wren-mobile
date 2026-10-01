import { canonicalizeEip155ChainId } from "../../domain/chain";
import type { NetworkScope } from "../../components/assets/networkScopePresentation";

export const HOME_NETWORK_SCOPE_STORAGE_KEY = "wren.wallet.network-scope.v2";

const listeners = new Set<(scope: NetworkScope) => void>();

/** Keeps mounted Wallet routes consistent with the current session's scope choice. */
export function subscribeToWalletNetworkScopePreference(
  listener: (scope: NetworkScope) => void,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export type HomeNetworkScopeStorage = Readonly<{
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}>;

/**
 * Public presentation preference only. Missing, corrupt, or unavailable local
 * storage fails soft to the aggregate Wallet view.
 */
export async function readWalletNetworkScopePreference(
  storage: HomeNetworkScopeStorage,
): Promise<NetworkScope> {
  try {
    const value = await storage.getItem(HOME_NETWORK_SCOPE_STORAGE_KEY);
    if (value === "all") return value;
    return value ? canonicalizeEip155ChainId(value) : "all";
  } catch {
    return "all";
  }
}

export async function writeWalletNetworkScopePreference(
  storage: HomeNetworkScopeStorage,
  scope: NetworkScope,
): Promise<boolean> {
  // Session presentation must settle before returning to another mounted Wallet,
  // even when preference persistence is slow or unavailable.
  for (const listener of listeners) {
    try {
      listener(scope);
    } catch {
      // A detached presentation consumer cannot invalidate the scope choice.
    }
  }
  try {
    await storage.setItem(HOME_NETWORK_SCOPE_STORAGE_KEY, scope);
    return true;
  } catch {
    return false;
  }
}
