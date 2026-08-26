let activePresentations = 0;

/** True only while a native-owned protected review or secret flow is presented. */
export function isProtectedNativePresentationActive(): boolean {
  return activePresentations > 0;
}

/**
 * Keeps app-level lifecycle privacy from treating a native system prompt as a
 * real app withdrawal. Native presenters own capture, lifecycle, and authority
 * until their exact terminal result settles.
 */
export async function withProtectedNativePresentation<T>(
  present: () => Promise<T>,
): Promise<T> {
  activePresentations += 1;
  try {
    return await present();
  } finally {
    activePresentations -= 1;
  }
}
