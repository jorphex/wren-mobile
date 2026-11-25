import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { SettingsDataScreen } from "../../src/components/settings/SettingsDataScreen";

export default function SettingsDataRoute() {
  return <SettingsDataScreen database={usePublicDatabase()} />;
}
