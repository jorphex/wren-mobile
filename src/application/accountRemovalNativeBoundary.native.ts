import { nativeVault } from "../adapters/nativeVault/vault";
import { nativeAuthorityCoordinator } from "./nativeSecretAccounts";
import type {
  AccountRemovalNativeBoundary,
  AccountRemovalNativeTransition,
  VaultDeletionAuthorization,
} from "./accountRemoval";
import type { VaultReconciliationSnapshot } from "../ports/vault";

/** App-only binding; tests import the pure accountRemoval module instead. */
export function createProductionAccountRemovalNativeBoundary(
  deferStatusPublication = false,
): AccountRemovalNativeBoundary {
  return Object.freeze({
    async beginTransition(): Promise<AccountRemovalNativeTransition> {
      const transition = await nativeAuthorityCoordinator.beginLockedTransition(
        {
          publishStatus: !deferStatusPublication,
        },
      );
      return Object.freeze({
        mutate: <Result>(operation: () => Promise<Result>) =>
          transition.mutate(operation),
        async reconcileCommitted(
          readSnapshot: () => Promise<VaultReconciliationSnapshot>,
        ) {
          await transition.reconcileCommitted(readSnapshot);
        },
        finish: () => transition.finish(),
        abort: () => transition.abort(),
      });
    },
    async authorizeVaultDeletion(
      vaultId: string,
    ): Promise<VaultDeletionAuthorization> {
      const result = await nativeVault.authorizeVaultDeletion(vaultId);
      if (result.outcome === "authorized" || result.outcome === "cancelled") {
        return Object.freeze({ outcome: result.outcome });
      }
      throw new Error("Native vault deletion authorization was invalid");
    },
    async deleteAuthorizedVault(vaultId: string) {
      const result = await nativeVault.deleteAuthorizedVault(vaultId);
      if (result.outcome !== "completed")
        throw new Error("Native vault deletion result was invalid");
      return Object.freeze({ outcome: "completed" as const });
    },
  });
}
