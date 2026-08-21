/**
 * Presentation for a user's local attestation. This never represents Wren
 * verification, trust, or a safety decision.
 */
export function contactOutsideWrenStatus(
  checkedOutsideWrenAt: number | undefined,
): string {
  return checkedOutsideWrenAt === undefined
    ? "Saved on this device — no outside check recorded"
    : `You marked this address as checked outside Wren · ${outsideWrenCheckDate(checkedOutsideWrenAt)}`;
}

/** Compact row/picker copy; still a user statement, never verification. */
export function compactContactOutsideWrenStatus(
  checkedOutsideWrenAt: number | undefined,
): string {
  return checkedOutsideWrenAt === undefined
    ? "Saved · no outside check recorded"
    : `Checked outside Wren · ${outsideWrenCheckDate(checkedOutsideWrenAt)}`;
}

export function outsideWrenCheckDate(timestamp: number): string {
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0) {
    return "Date unavailable";
  }
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  try {
    return new Intl.DateTimeFormat(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    }).format(date);
  } catch {
    return "Date unavailable";
  }
}
