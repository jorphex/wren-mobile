import * as Haptics from "expo-haptics";

/** Haptics supplement visible state; native or device refusal is never an error. */
export function wrenSelectionFeedback(): void {
  void Haptics.selectionAsync().catch(() => undefined);
}

/** One quiet confirmation, only after the clipboard accepts the write. */
export function wrenCopyFeedback(): void {
  wrenSelectionFeedback();
}

/** Opt-in feedback for a deliberate raised action, never ordinary navigation. */
export function wrenTactileFeedback(): void {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(
    () => undefined,
  );
}
