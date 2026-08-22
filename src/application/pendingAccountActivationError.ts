import type { Account } from "../domain/account";

/** A prior public admission must settle before another account mutation begins. */
export class PendingAccountActivationRequiredError extends Error {
  readonly code = "pending-account-activation-required" as const;

  constructor(readonly accountId: Account["id"]) {
    super("Finish selecting the saved account before adding another account");
    this.name = "PendingAccountActivationRequiredError";
  }
}
