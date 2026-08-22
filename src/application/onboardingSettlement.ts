export type OnboardingSettlementOutcome =
  "cancelled" | "completed" | "pending-completion";

/**
 * Keeps an already-admitted first-run account from re-entering an authority
 * flow when only durable product completion needs a retry. It deliberately
 * retains no account material; admission is already durable in public SQLite
 * before this coordinator is told it succeeded.
 */
export class OnboardingSettlement {
  private admissionPendingCompletion = false;

  constructor(private readonly complete: () => Promise<void>) {}

  get pendingCompletion(): boolean {
    return this.admissionPendingCompletion;
  }

  /** Restores a durable public admission found after a process restart. */
  resumePendingAdmission(): void {
    this.admissionPendingCompletion = true;
  }

  async begin(
    admit: () => Promise<boolean>,
  ): Promise<OnboardingSettlementOutcome> {
    if (this.admissionPendingCompletion) return this.retryCompletion();
    if (!(await admit())) return "cancelled";
    this.admissionPendingCompletion = true;
    return this.retryCompletion();
  }

  /** Recovery must run even when another durable admission already awaits product completion. */
  async recoverBeforeCompletion(
    recover: () => Promise<boolean>,
  ): Promise<OnboardingSettlementOutcome> {
    if (!(await recover())) return "cancelled";
    this.admissionPendingCompletion = true;
    return this.retryCompletion();
  }

  async retryCompletion(): Promise<OnboardingSettlementOutcome> {
    if (!this.admissionPendingCompletion) {
      throw new Error("No admitted onboarding account needs completion");
    }
    try {
      await this.complete();
      this.admissionPendingCompletion = false;
      return "completed";
    } catch {
      return "pending-completion";
    }
  }
}
