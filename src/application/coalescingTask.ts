/** Keeps one async task single-flight while remembering every trigger that arrives in flight. */
export class CoalescingTask {
  #operation: () => Promise<void>;
  #running = false;
  #rerunRequested = false;

  constructor(operation: () => Promise<void>) {
    this.#operation = operation;
  }

  update(operation: () => Promise<void>): void {
    this.#operation = operation;
  }

  trigger(): void {
    if (this.#running) {
      this.#rerunRequested = true;
      return;
    }
    this.#running = true;
    void this.#drain();
  }

  async #drain(): Promise<void> {
    do {
      this.#rerunRequested = false;
      try {
        await this.#operation();
      } catch {
        // The owner decides how durable retry state is retained.
      }
    } while (this.#rerunRequested);
    this.#running = false;
  }
}
