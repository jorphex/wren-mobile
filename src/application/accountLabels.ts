import type { Account } from "../domain/account";
import type { AccountProfile } from "../domain/accountProfile";

export function accountDisplayLabels(
  accounts: readonly Account[],
  profiles: ReadonlyMap<Account["id"], AccountProfile>,
): Readonly<Record<string, string>> {
  const totals = { local: 0, watch: 0 };
  for (const account of accounts) {
    totals[account.type === "watch" ? "watch" : "local"] += 1;
  }
  const positions = { local: 0, watch: 0 };
  const labels: Record<string, string> = Object.create(null) as Record<
    string,
    string
  >;
  for (const account of accounts) {
    const profile = profiles.get(account.id);
    if (profile) {
      labels[account.id] = profile.label;
      continue;
    }
    const kind = account.type === "watch" ? "watch" : "local";
    positions[kind] += 1;
    const base = kind === "watch" ? "Watch account" : "Local wallet";
    labels[account.id] = totals[kind] > 1 ? `${base} ${positions[kind]}` : base;
  }
  return Object.freeze(labels);
}
