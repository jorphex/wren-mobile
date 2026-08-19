package io.github.jorphex.wren.vault

/**
 * Publishes reconciliation results only while their lifecycle epoch is still current.
 *
 * Starting a reconciliation clears old authority and supersedes earlier work. The epoch comparison
 * and snapshot write share the same monitor as [clear], so neither out-of-order completion nor work
 * begun before a lifecycle lock can repopulate stale admission state.
 */
internal class AndroidReconciliationSnapshotStore<T>(
  private val emptySnapshot: T,
) {
  private val monitor = Any()
  private var epoch = 0L
  private var isLifecycleActive = true

  @Volatile private var snapshot = emptySnapshot

  fun begin(): Long? = synchronized(monitor) {
    if (!isLifecycleActive) return@synchronized null
    epoch += 1
    snapshot = emptySnapshot
    epoch
  }

  fun current(): T = snapshot

  fun publish(expectedEpoch: Long, nextSnapshot: T): Boolean = synchronized(monitor) {
    if (epoch != expectedEpoch) {
      false
    } else {
      snapshot = nextSnapshot
      true
    }
  }

  fun clear() {
    synchronized(monitor) {
      epoch += 1
      snapshot = emptySnapshot
    }
  }

  fun enterBackground() {
    synchronized(monitor) {
      isLifecycleActive = false
      epoch += 1
      snapshot = emptySnapshot
    }
  }

  fun enterForeground() {
    synchronized(monitor) {
      isLifecycleActive = true
    }
  }

  fun clearIfCurrent(expectedEpoch: Long): Boolean = synchronized(monitor) {
    if (epoch != expectedEpoch) {
      false
    } else {
      epoch += 1
      snapshot = emptySnapshot
      true
    }
  }
}
