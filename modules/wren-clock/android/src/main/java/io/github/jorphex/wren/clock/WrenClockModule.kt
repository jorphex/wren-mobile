package io.github.jorphex.wren.clock

import android.os.SystemClock
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WrenClockModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WrenClock")

    Function("elapsedMilliseconds") {
      SystemClock.elapsedRealtime().toDouble()
    }
  }
}
