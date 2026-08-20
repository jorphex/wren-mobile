export type ActivityRecoveryCheckOutcome =
  "no-evidence" | "submitted" | "failed" | "cancelled";

export function updateCheckedUncertain(
  current: ReadonlySet<string>,
  operationId: string,
  outcome: ActivityRecoveryCheckOutcome,
): ReadonlySet<string> {
  const next = new Set(current);
  if (outcome === "no-evidence") next.add(operationId);
  else next.delete(operationId);
  return next;
}

export function canOfferIdenticalByteRetry(
  checked: ReadonlySet<string>,
  operationId: string,
  recoveryActive: boolean,
): boolean {
  return !recoveryActive && checked.has(operationId);
}

export function canStartIdenticalByteRetry(
  checked: ReadonlySet<string>,
  operationId: string,
  recoveryActive: boolean,
  confirmed: boolean,
): boolean {
  return (
    confirmed &&
    canOfferIdenticalByteRetry(checked, operationId, recoveryActive)
  );
}
