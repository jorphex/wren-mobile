import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { ReadOnlyInspectorScreen } from "../../src/components/inspector/ReadOnlyInspectorScreen";

export default function InspectorRoute() {
  return <ReadOnlyInspectorScreen database={usePublicDatabase()} />;
}
