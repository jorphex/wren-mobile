import { useSQLiteContext } from "expo-sqlite";

import { useActivityTimeline } from "../../src/application/useActivityTimeline";
import { ActivityScreen } from "../../src/components/activity/ActivityScreen";

export default function ActivityRoute() {
  const database = useSQLiteContext();
  const timeline = useActivityTimeline(database);

  return (
    <ActivityScreen
      onRefresh={() => void timeline.refresh()}
      refreshing={timeline.refreshing}
      snapshot={timeline}
    />
  );
}
