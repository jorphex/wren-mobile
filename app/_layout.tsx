import { Stack } from "expo-router";
import { SQLiteProvider } from "expo-sqlite";

import { migratePublicDatabase } from "../src/adapters/sqlite/migrations";

export default function RootLayout() {
  return (
    <SQLiteProvider
      databaseName="wren-public.db"
      onInit={migratePublicDatabase}
    >
      <Stack
        screenOptions={{
          headerShown: false,
          animation: "none",
        }}
      />
    </SQLiteProvider>
  );
}
