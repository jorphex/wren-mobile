import { useSQLiteContext } from "expo-sqlite";

import { SettingsDataScreen } from "../../src/components/settings/SettingsDataScreen";

export default function SettingsDataRoute() {
  return <SettingsDataScreen database={useSQLiteContext()} />;
}
