let activePresentations = 0;
let refreshAfterSettlement = false;
const settlementWaiters = new Set<(shouldRefresh: boolean) => void>();

/** True only while a native-owned protected review or secret flow is presented. */
export function isProtectedNativePresentationActive(): boolean {
  return activePresentations > 0;
}

/** Resolves after active presentations settle and says whether authority should refresh. */
export function waitForProtectedNativePresentations(): Promise<boolean> {
  if (activePresentations === 0) return Promise.resolve(false);
  return new Promise((resolve) => settlementWaiters.add(resolve));
}

/**
 * Keeps app-level lifecycle privacy from treating a native system prompt as a
 * real app withdrawal. Native presenters own capture, lifecycle, and authority
 * until their exact terminal result settles.
 */
export async function withProtectedNativePresentation<T>(
  present: () => Promise<T>,
  options: Readonly<{ refreshLifecycle?: boolean }> = {},
): Promise<T> {
  activePresentations += 1;
  if (options.refreshLifecycle !== false) refreshAfterSettlement = true;
  try {
    return await present();
  } finally {
    activePresentations -= 1;
    if (activePresentations === 0) {
      const shouldRefresh = refreshAfterSettlement;
      refreshAfterSettlement = false;
      const waiters = [...settlementWaiters];
      settlementWaiters.clear();
      waiters.forEach((resolve) => resolve(shouldRefresh));
    }
  }
}
