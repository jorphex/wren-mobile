import type { SQLiteDatabase } from "expo-sqlite";

import type {
  WalletCallStatusAdmission,
  WalletCallStatusSettlement,
} from "../walletConnect/walletCallStatusStore";
import type {
  WalletCallStatusResult,
  WalletCallStatusScope,
  WalletCallTerminalStatusCode,
} from "../../domain/walletCallStatus";
import {
  admitWalletCallBundle,
  settleWalletCallOperation,
} from "./walletCallOperations";

export interface SqliteWalletCallStatusAdapter {
  admit(
    scope: WalletCallStatusScope,
    callCount: number,
    requestedId?: string,
  ): Promise<WalletCallStatusAdmission>;
  settle(
    scope: WalletCallStatusScope,
    id: string,
    status: WalletCallTerminalStatusCode,
  ): Promise<WalletCallStatusSettlement>;
}

export function createSqliteWalletCallStatusAdapter(
  database: SQLiteDatabase,
  options: Readonly<{
    nowSeconds: () => number;
    randomBytes: (length: number) => Promise<Uint8Array>;
  }>,
): SqliteWalletCallStatusAdapter {
  const legacyStatus = (
    value: Readonly<{
      version: "2.0.0";
      id: string;
      chainId: `0x${string}`;
      status: 100 | 400;
      atomic: false;
    }>,
  ): WalletCallStatusResult =>
    Object.freeze({
      version: value.version,
      id: value.id,
      chainId: value.chainId,
      status: value.status,
      atomic: false,
    });
  return Object.freeze({
    async admit(
      scope: WalletCallStatusScope,
      callCount: number,
      requestedId?: string,
    ): Promise<WalletCallStatusAdmission> {
      const result = await admitWalletCallBundle(database, {
        scope,
        ...(requestedId !== undefined && { requestedId }),
        callCount,
        nowSeconds: options.nowSeconds(),
        randomBytes: options.randomBytes,
      });
      return result.state === "admitted"
        ? Object.freeze({
            state: "admitted",
            status: legacyStatus({ ...result.status, status: 100 }),
          })
        : result;
    },
    async settle(
      scope: WalletCallStatusScope,
      id: string,
      status: WalletCallTerminalStatusCode,
    ): Promise<WalletCallStatusSettlement> {
      // The sequential execution coordinator may only establish an off-chain
      // failure before any transaction was attached. On-chain terminal states
      // are receipt-derived exclusively by the recovery coordinator.
      if (status !== 400) return Object.freeze({ state: "unavailable" });
      const result = await settleWalletCallOperation(database, {
        scope,
        id,
        status,
        nowSeconds: options.nowSeconds(),
      });
      return result
        ? Object.freeze({
            state: "updated",
            status: legacyStatus({ ...result, status: 400 }),
          })
        : Object.freeze({ state: "unknown" });
    },
  });
}
