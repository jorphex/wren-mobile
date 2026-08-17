import { getAddress } from "ethers";

export interface WatchOnlyAccount {
  readonly id: `watch:${string}`;
  readonly type: "watch";
  readonly address: string;
}

export function createWatchOnlyAccount(candidate: string): WatchOnlyAccount {
  const address = getAddress(candidate.trim());

  return Object.freeze({
    id: `watch:${address.toLowerCase()}`,
    type: "watch",
    address,
  });
}

export function canAccountSign(account: WatchOnlyAccount): false {
  void account;
  return false;
}
