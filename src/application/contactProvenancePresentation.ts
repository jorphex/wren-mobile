/** Compact row/picker copy; still a user statement, never verification. */
export function compactContactOutsideWrenStatus(
  checkedOutsideWrenAt: number | undefined,
): string | undefined {
  return checkedOutsideWrenAt === undefined
    ? undefined
    : `Address checked · ${outsideWrenCheckDate(checkedOutsideWrenAt)}`;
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
