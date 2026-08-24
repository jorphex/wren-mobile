import type {
  VaultReconciliationResult,
  VaultReconciliationSnapshot,
  VaultStatus,
} from "../ports/vault";

export interface NativeAuthorityPort {
  lock(): Promise<void>;
  reconcile(
    snapshot: VaultReconciliationSnapshot,
  ): Promise<VaultReconciliationResult>;
  getStatus(): Promise<VaultStatus>;
}

export type CoordinatedReconcile =
  | {
      readonly outcome: "reconciled";
      readonly epoch: number;
      readonly reconciliation: VaultReconciliationResult;
    }
  | { readonly outcome: "stale"; readonly epoch: number };

/** Serializes native authority operations and prevents stale snapshots reaching native. */
export class NativeAuthorityCoordinator {
  #epoch = 0;
  #transitionEpoch: number | undefined;
  #transitionBarrier: Promise<void> | undefined;
  #releaseTransition: (() => void) | undefined;
  #publishTransitionStatus = true;
  #lifecycleLock: Promise<void> | undefined;
  #tail: Promise<void> = Promise.resolve();
  #statusListeners = new Set<() => void>();

  constructor(private readonly native: NativeAuthorityPort) {}

  subscribeStatus(listener: () => void): () => void {
    this.#statusListeners.add(listener);
    return () => this.#statusListeners.delete(listener);
  }

  invalidate(): number {
    this.#epoch += 1;
    this.#clearTransition();
    return this.#epoch;
  }

  async beginLockedTransition(
    options: Readonly<{ publishStatus?: boolean }> = {},
  ): Promise<NativeAuthorityTransition> {
    if (this.#lifecycleLock) {
      throw new Error("Native authority is locking for app background");
    }
    const epoch = this.invalidate();
    this.#transitionEpoch = epoch;
    this.#publishTransitionStatus = options.publishStatus !== false;
    this.#transitionBarrier = new Promise<void>((resolve) => {
      this.#releaseTransition = resolve;
    });
    try {
      await this.#enqueue(async () => this.native.lock());
    } catch (error) {
      if (this.#transitionEpoch === epoch && this.#epoch === epoch) {
        this.invalidate();
      }
      this.#notifyStatusChanged();
      throw error;
    }
    if (this.#transitionEpoch !== epoch || this.#epoch !== epoch) {
      throw new Error("Native authority transition was superseded");
    }
    return new NativeAuthorityTransition(this, epoch);
  }

  async lockAndInvalidate(): Promise<void> {
    this.invalidate();
    try {
      await this.#enqueue(async () => {
        await this.native.lock();
      });
    } finally {
      this.#notifyStatusChanged();
    }
  }

  /**
   * Default-denies lifecycle authority without breaking a native operation
   * that intentionally owns Android UI while the app is backgrounded.
   */
  lockForLifecycle(): Promise<void> {
    if (this.#lifecycleLock) return this.#lifecycleLock;
    const transitionBarrier = this.#transitionBarrier;
    let request: Promise<void>;
    request = (async () => {
      if (transitionBarrier) await transitionBarrier;
      this.invalidate();
      await this.#enqueue(async () => this.native.lock());
    })().finally(() => {
      if (this.#lifecycleLock === request) this.#lifecycleLock = undefined;
      // Lifecycle consumers immediately reconcile when notified. Publish only
      // after withdrawing the lock, or every subscriber observes a stale
      // epoch and can remain in its loading state until another app-state
      // transition happens.
      this.#notifyStatusChanged();
    });
    this.#lifecycleLock = request;
    return request;
  }

  /** Waits until every lifecycle lock already requested by mounted owners has settled. */
  async waitForLifecycleLock(): Promise<void> {
    for (;;) {
      const request = this.#lifecycleLock;
      if (!request) return;
      await request;
    }
  }

  async reconcileIfCurrent(
    readSnapshot: () => Promise<VaultReconciliationSnapshot>,
  ): Promise<CoordinatedReconcile> {
    const epoch = this.#epoch;
    if (this.#transitionEpoch !== undefined || this.#lifecycleLock)
      return Object.freeze({ outcome: "stale", epoch });
    return this.#enqueue(async () => {
      if (epoch !== this.#epoch)
        return Object.freeze({ outcome: "stale", epoch });
      let snapshot: VaultReconciliationSnapshot;
      try {
        snapshot = await readSnapshot();
        if (epoch !== this.#epoch) {
          return Object.freeze({ outcome: "stale", epoch });
        }
        return Object.freeze({
          outcome: "reconciled" as const,
          epoch,
          reconciliation: await this.native.reconcile(snapshot),
        });
      } catch (error) {
        await this.#lockAfterFailure();
        throw error;
      }
    });
  }

  async reconcileCurrent(
    readSnapshot: () => Promise<VaultReconciliationSnapshot>,
  ): Promise<VaultReconciliationResult> {
    try {
      for (;;) {
        const result = await this.reconcileIfCurrent(readSnapshot);
        if (result.outcome === "reconciled") return result.reconciliation;
        const transitionBarrier = this.#transitionBarrier;
        const lifecycleLock = this.#lifecycleLock;
        if (transitionBarrier) await transitionBarrier;
        else if (lifecycleLock) await lifecycleLock;
      }
    } finally {
      this.#notifyStatusChanged();
    }
  }

  async statusIfCurrent(epoch: number): Promise<VaultStatus | undefined> {
    return this.#enqueue(async () => {
      if (
        epoch !== this.#epoch ||
        this.#transitionEpoch !== undefined ||
        this.#lifecycleLock
      )
        return undefined;
      try {
        const status = await this.native.getStatus();
        return epoch === this.#epoch ? status : undefined;
      } catch (error) {
        await this.#lockAfterFailure();
        throw error;
      }
    });
  }

  async #failClosed() {
    this.invalidate();
    await this.#enqueue(async () => this.native.lock());
  }

  async #lockAfterFailure() {
    this.invalidate();
    try {
      await this.native.lock();
    } catch {
      // The original failure remains authoritative; a later caller retries lock.
    }
  }

  async #enqueue<T>(operation: () => Promise<T>): Promise<T> {
    let release: (() => void) | undefined;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.#tail;
    this.#tail = next;
    await previous;
    try {
      return await operation();
    } finally {
      release?.();
    }
  }

  async reconcileTransition(
    epoch: number,
    readSnapshot: () => Promise<VaultReconciliationSnapshot>,
  ): Promise<VaultReconciliationResult> {
    return this.#enqueue(async () => {
      this.#assertTransition(epoch);
      try {
        const snapshot = await readSnapshot();
        this.#assertTransition(epoch);
        const result = await this.native.reconcile(snapshot);
        this.#assertTransition(epoch);
        return result;
      } catch (error) {
        await this.#lockTransitionAfterFailure(epoch);
        throw error;
      }
    });
  }

  async mutateTransition<T>(
    epoch: number,
    mutate: () => Promise<T>,
  ): Promise<T> {
    return this.#enqueue(async () => {
      this.#assertTransition(epoch);
      try {
        const value = await mutate();
        this.#assertTransition(epoch);
        return value;
      } catch (error) {
        await this.#lockTransitionAfterFailure(epoch);
        throw error;
      }
    });
  }

  async finishTransition(epoch: number) {
    this.#assertTransition(epoch);
    const publishStatus = this.#publishTransitionStatus;
    this.#clearTransition();
    if (publishStatus) this.#notifyStatusChanged();
  }

  async abortTransition(epoch: number) {
    if (this.#transitionEpoch !== epoch) return;
    if (this.#publishTransitionStatus) {
      await this.lockAndInvalidate();
      return;
    }
    this.invalidate();
    await this.#enqueue(async () => this.native.lock());
  }

  /** Publishes a transition already settled behind a native presentation boundary. */
  publishStatusChanged(): void {
    this.#notifyStatusChanged();
  }

  async #lockTransitionAfterFailure(epoch: number) {
    if (this.#transitionEpoch !== epoch || this.#epoch !== epoch) return;
    const publishStatus = this.#publishTransitionStatus;
    try {
      await this.#lockAfterFailure();
    } finally {
      if (publishStatus) this.#notifyStatusChanged();
    }
  }

  #assertTransition(epoch: number) {
    if (this.#epoch !== epoch || this.#transitionEpoch !== epoch) {
      throw new Error("Native authority transition was superseded");
    }
  }

  #clearTransition() {
    this.#transitionEpoch = undefined;
    this.#publishTransitionStatus = true;
    this.#releaseTransition?.();
    this.#releaseTransition = undefined;
    this.#transitionBarrier = undefined;
  }

  #notifyStatusChanged() {
    for (const listener of this.#statusListeners) {
      try {
        listener();
      } catch {
        // One view cannot prevent other mounted authority views refreshing.
      }
    }
  }
}

export class NativeAuthorityTransition {
  constructor(
    private readonly coordinator: NativeAuthorityCoordinator,
    private readonly epoch: number,
  ) {}
  reconcileCommitted(readSnapshot: () => Promise<VaultReconciliationSnapshot>) {
    return this.coordinator.reconcileTransition(this.epoch, readSnapshot);
  }
  mutate<T>(operation: () => Promise<T>) {
    return this.coordinator.mutateTransition(this.epoch, operation);
  }
  finish() {
    return this.coordinator.finishTransition(this.epoch);
  }
  abort() {
    return this.coordinator.abortTransition(this.epoch);
  }
}
