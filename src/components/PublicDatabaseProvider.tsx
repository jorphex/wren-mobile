import { openDatabaseAsync, type SQLiteDatabase } from "expo-sqlite";
import {
  createContext,
  type PropsWithChildren,
  useContext,
  useEffect,
  useState,
} from "react";

import { bootstrapProductDatabase } from "../application/productBootstrap";

const PublicDatabaseContext = createContext<SQLiteDatabase | null>(null);
let databasePromise: Promise<SQLiteDatabase> | undefined;

function openPublicDatabase(): Promise<SQLiteDatabase> {
  // Activity replacement remounts React while keeping the same native SQLite module.
  // The module owns connection teardown after its pending work has stopped.
  return (databasePromise ??= openDatabaseAsync("wren-public.db")
    .then(async (database) => {
      await bootstrapProductDatabase(database);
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
