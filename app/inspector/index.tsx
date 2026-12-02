import { useMemo } from "react";

import { createReadOnlyInspectorConfiguredRpcPort } from "../../src/application/readOnlyInspectorConfiguredRpc";
import { usePublicDatabase } from "../../src/components/PublicDatabaseProvider";
import { ReadOnlyInspectorScreen } from "../../src/components/inspector/ReadOnlyInspectorScreen";

export default function InspectorRoute() {
  const database = usePublicDatabase();
  const configuredRpc = useMemo(
    () => createReadOnlyInspectorConfiguredRpcPort(database),
    [database],
  );
  return <ReadOnlyInspectorScreen configuredRpc={configuredRpc} />;
}
