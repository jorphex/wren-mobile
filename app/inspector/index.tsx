import { useSQLiteContext } from "expo-sqlite";

import { ReadOnlyInspectorScreen } from "../../src/components/inspector/ReadOnlyInspectorScreen";

export default function InspectorRoute() {
  return <ReadOnlyInspectorScreen database={useSQLiteContext()} />;
}
