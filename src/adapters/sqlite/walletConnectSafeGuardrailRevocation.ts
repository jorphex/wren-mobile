import type { SQLiteDatabase } from "expo-sqlite";

import type { DappGuardrailScope } from "../../domain/dappGuardrail";
import type { WalletConnectSafeGuardrailRevocationStore } from "../../application/walletConnectSafeGuardrailRuntime";
import {
  removeSessionGuardrailsForSessionScopesInTransaction,
  notifySessionGuardrailsChanged,
} from "./sessionGuardrails";
import { removeWalletConnectSafePermissionsForSessionScopesInTransaction } from "./walletConnectSafePermissions";

const SESSION_SCOPE = /^wc-session-v1:[0-9a-f]{64}$/u;
const MAX_SCOPES = 64;

function exactScopes(
  candidates: readonly DappGuardrailScope["sessionScope"][],
): readonly DappGuardrailScope["sessionScope"][] {
  if (
    !Array.isArray(candidates) ||
    candidates.length > MAX_SCOPES ||
    candidates.some(
      (scope) => typeof scope !== "string" || !SESSION_SCOPE.test(scope),
    )
  ) {
    throw new Error("WalletConnect safety revocation is unavailable");
  }
  if (new Set(candidates).size !== candidates.length) {
    throw new Error("WalletConnect safety revocation is unavailable");
  }
  return Object.freeze([...candidates]);
}

/**
 * The one paired deletion boundary for WalletConnect local revocation. It is
 * intentionally separate from migration DDL: callers supply only hashed
 * session scopes and cannot separately delete permissions or policies.
 */
export function createSqliteWalletConnectSafeGuardrailRevocationStore(
  database: SQLiteDatabase,
): WalletConnectSafeGuardrailRevocationStore {
  return Object.freeze({
    async removeForSessionScopesAtomically(
      candidates: readonly DappGuardrailScope["sessionScope"][],
    ) {
      const scopes = exactScopes(candidates);
      let guardrailsChanged = false;
      await database.withExclusiveTransactionAsync(async (transaction) => {
        await removeWalletConnectSafePermissionsForSessionScopesInTransaction(
          transaction,
          scopes,
        );
        guardrailsChanged =
          (await removeSessionGuardrailsForSessionScopesInTransaction(
            transaction,
            scopes,
          )) > 0;
      });
      // No change notification can escape a rolled-back transaction.
      if (guardrailsChanged) notifySessionGuardrailsChanged();
    },
  });
}
