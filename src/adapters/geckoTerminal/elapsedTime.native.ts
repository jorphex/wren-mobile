import { requireNativeModule } from "expo";

const clock = requireNativeModule<{ elapsedMilliseconds(): number }>(
  "WrenClock",
);

export function elapsedTimeMs(): number {
  return clock.elapsedMilliseconds();
}
