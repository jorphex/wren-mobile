/** One shared public-address abbreviation. Full values remain available to copy. */
export function compactAddress(value: string, condensed = false): string {
  const leadingCharacters = condensed ? 4 : 6;
  if (value.length <= leadingCharacters + 5) return value;
  return `${value.slice(0, leadingCharacters)}…${value.slice(-4)}`;
}
