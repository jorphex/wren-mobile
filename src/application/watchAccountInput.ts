import type { EnsResolutionObservation } from "./ensResolution";
import { classifyManualRecipientInput } from "./sendRecipient";
import {
  createWatchOnlyAccount,
  type WatchOnlyAccount,
} from "../domain/account";

export type ResolvedWatchAccountInput = Readonly<{
  readonly account: WatchOnlyAccount;
  readonly ens: EnsResolutionObservation | null;
}>;

/**
 * Resolve one Watch-account field submission. A valid address never performs
 * network work; an ENS name is resolved once and admitted during the same
 * action, so the user never has to press Add twice.
 */
export async function resolveWatchAccountInput(
  candidate: unknown,
  resolveEns: (name: string) => Promise<EnsResolutionObservation>,
): Promise<ResolvedWatchAccountInput> {
  const input = classifyManualRecipientInput(candidate);
  if (input.kind === "address") {
    return Object.freeze({
      account: createWatchOnlyAccount(input.address),
      ens: null,
    });
  }
  if (input.kind !== "ens") throw new Error("Invalid Watch account input");
  const ens = await resolveEns(input.name);
  if (ens.name !== input.name) throw new Error("ENS name changed");
  return Object.freeze({
    account: createWatchOnlyAccount(ens.address),
    ens,
  });
}
