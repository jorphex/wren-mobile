import ExpoModulesCore

public class WrenClockModule: Module {
  private let origin = ContinuousClock.now

  public func definition() -> ModuleDefinition {
    Name("WrenClock")

    Function("elapsedMilliseconds") {
      let duration = self.origin.duration(to: ContinuousClock.now).components
      return Double(duration.seconds) * 1_000 + Double(duration.attoseconds) / 1e15
    }
  }
}
