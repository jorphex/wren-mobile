package io.github.jorphex.wren.vault

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidReconciliationSnapshotStoreTest {
  @Test fun `result from before clear cannot repopulate snapshot`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val staleEpoch = requireNotNull(store.begin())

    store.clear()

    assertFalse(store.publish(staleEpoch, "stale"))
    assertEquals("empty", store.current())
  }

  @Test fun `result in current epoch publishes`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val currentEpoch = requireNotNull(store.begin())

    assertTrue(store.publish(currentEpoch, "current"))
    assertEquals("current", store.current())
  }

  @Test fun `new reconciliation clears old authority while work is in flight`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val firstEpoch = requireNotNull(store.begin())
    assertTrue(store.publish(firstEpoch, "old authority"))

    requireNotNull(store.begin())

    assertEquals("empty", store.current())
  }

  @Test fun `later reconciliation can publish after clear`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val staleEpoch = requireNotNull(store.begin())
    store.clear()
    val currentEpoch = requireNotNull(store.begin())

    assertFalse(store.publish(staleEpoch, "stale"))
    assertTrue(store.publish(currentEpoch, "current"))
    assertEquals("current", store.current())
  }

  @Test fun `later reconciliation supersedes earlier result in the same lifecycle`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val earlierEpoch = requireNotNull(store.begin())
    val laterEpoch = requireNotNull(store.begin())

    assertTrue(store.publish(laterEpoch, "later"))
    assertFalse(store.publish(earlierEpoch, "earlier"))
    assertEquals("later", store.current())
  }

  @Test fun `stale reconciliation failure cannot clear a later result`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val staleEpoch = requireNotNull(store.begin())
    val currentEpoch = requireNotNull(store.begin())
    assertTrue(store.publish(currentEpoch, "current"))

    assertFalse(store.clearIfCurrent(staleEpoch))
    assertEquals("current", store.current())
  }

  @Test fun `current reconciliation failure clears the snapshot`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val currentEpoch = requireNotNull(store.begin())
    assertTrue(store.publish(currentEpoch, "current"))

    assertTrue(store.clearIfCurrent(currentEpoch))
    assertEquals("empty", store.current())
  }

  @Test fun `background rejects reconciliation until foreground`() {
    val store = AndroidReconciliationSnapshotStore("empty")
    val activeEpoch = requireNotNull(store.begin())
    assertTrue(store.publish(activeEpoch, "active"))

    store.enterBackground()

    assertEquals("empty", store.current())
    assertEquals(null, store.begin())
    assertFalse(store.publish(activeEpoch, "stale"))

    store.enterForeground()
    val foregroundEpoch = requireNotNull(store.begin())
    assertTrue(store.publish(foregroundEpoch, "foreground"))
    assertEquals("foreground", store.current())
  }
}
