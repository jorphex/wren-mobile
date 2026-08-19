export type EarnReadSuspensionReason = "authority-changed" | "background";

export interface EarnReadLifecycleOptions {
  readonly getAppState: () => string;
  readonly subscribeAppState: (listener: (state: string) => void) => () => void;
  readonly subscribeAuthority?: (listener: () => void) => () => void;
  readonly reloadOnAuthorityChange?: boolean;
  readonly invalidate: () => void;
  readonly load: () => void;
  readonly suspend: (reason: EarnReadSuspensionReason) => void;
}

/**
 * Starts one focus-owned read lifecycle. Listeners are installed before the
 * current state is sampled, so no foreground/background or authority change
 * can fall between the initial check and the first load.
 */
export function startEarnReadLifecycle(
  options: EarnReadLifecycleOptions,
): () => void {
  let closed = false;
  let installing = true;
  let authorityChangedWhileInstalling = false;
  const onAppState = (state: string) => {
    if (closed) return;
    if (state === "active") {
      if (!installing) options.load();
      return;
    }
    options.invalidate();
    options.suspend("background");
  };
  const onAuthorityChange = () => {
    if (closed) return;
    if (installing) authorityChangedWhileInstalling = true;
    options.invalidate();
    options.suspend("authority-changed");
    if (
      !installing &&
      options.reloadOnAuthorityChange !== false &&
      options.getAppState() === "active"
    ) {
      options.load();
    }
  };

  const unsubscribeAppState = options.subscribeAppState(onAppState);
  const unsubscribeAuthority = options.subscribeAuthority?.(onAuthorityChange);
  const initialAppState = options.getAppState();
  installing = false;
  if (initialAppState === "active") {
    if (
      !authorityChangedWhileInstalling ||
      options.reloadOnAuthorityChange !== false
    ) {
      options.load();
    }
  } else {
    options.invalidate();
    options.suspend("background");
  }

  return () => {
    if (closed) return;
    closed = true;
    unsubscribeAuthority?.();
    unsubscribeAppState();
    options.invalidate();
  };
}
