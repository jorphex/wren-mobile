import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useState,
} from "react";

import WrenVaultModule from "../../modules/wren-vault";
import { reconcileSigningProfiles } from "../adapters/nativeVault/signingProfiles";
import { listEvmChainConfigs } from "../adapters/sqlite/chains";
import { initializePublicDatabase } from "../application/initializePublicDatabase";
import { bootstrapProductDatabase } from "../application/productBootstrap";

const PublicDatabaseContext = createContext<SQLiteDatabase | null>(null);
let databasePromise: Promise<SQLiteDatabase> | undefined;

function openPublicDatabase(): Promise<SQLiteDatabase> {
  // Activity replacement remounts React while keeping the same native SQLite module.
  // The module owns connection teardown after its pending work has stopped.
  return (databasePromise ??= openDatabaseAsync("wren-public.db")
    .then(async (database) => {
      await bootstrapProductDatabase(database, async (connection) => {
        await initializePublicDatabase(connection);
        if (!WrenVaultModule.nativeSigningEnabled) return;
        const chains = await listEvmChainConfigs(connection);
        await reconcileSigningProfiles(
          chains
            .filter(({ source }) => source === "custom")
            .map(({ id }) => id),
        );
      });
      return database;
    })
    .catch((error: unknown) => {
      databasePromise = undefined;
      throw error;
    }));
}

type DatabaseState =
  | { phase: "opening" }
  | { phase: "ready"; database: SQLiteDatabase }
  | { phase: "failed"; error: unknown };

export function PublicDatabaseProvider({ children }: PropsWithChildren) {
  const [state, setState] = useState<DatabaseState>({ phase: "opening" });

  useEffect(() => {
    let mounted = true;
    void openPublicDatabase().then(
      (database) => {
        if (mounted) setState({ phase: "ready", database });
      },
      (error: unknown) => {
        if (mounted) setState({ phase: "failed", error });
      },
    );
    return () => {
      mounted = false;
    };
  }, []);

  if (state.phase === "failed") throw state.error;
  if (state.phase === "opening") return null;
  return (
    <PublicDatabaseContext value={state.database}>
      {children}
    </PublicDatabaseContext>
  );
}

export function usePublicDatabase(): SQLiteDatabase {
  const database = useContext(PublicDatabaseContext);
  if (database === null) throw new Error("Public database is unavailable");
  return database;
}
