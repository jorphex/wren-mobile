import { ZeroAddress } from "ethers";

import { decodeErc20TransferCalldata } from "./erc20TransferPreflight";
import { decodeTokenAuthorization } from "./tokenAuthorization";

/** Positions count hexadecimal characters, excluding the 0x prefix. */
export interface AddressSafetyHint {
  readonly address: string;
  /** An empty list means an exact previously submitted address. */
  readonly matchingPositions: readonly number[];
}

const PREFIX = [0, 1, 2, 3];
const SUFFIX = [36, 37, 38, 39];
const MIDDLE = [7, 11, 15, 19, 23, 27, 31, 35];

export function addressSafetyPositions(
  candidate: string,
  previous: string,
): readonly number[] {
  const address = candidate.toLowerCase().slice(2);
  const prior = previous.toLowerCase().slice(2);
  if (address === prior) return [];
  const matches = (positions: readonly number[]) =>
    positions.filter((position) => address[position] === prior[position]);
  const prefix = matches(PREFIX);
  const suffix = matches(SUFFIX);
  if (prefix.length + suffix.length < 6) return [];
  const middle = matches(MIDDLE);
  const contiguousEnds =
    (suffix.length === 4 && address.slice(0, 3) === prior.slice(0, 3)) ||
    (prefix.length === 4 && address.slice(-3) === prior.slice(-3));
  if (
    !contiguousEnds &&
    (middle.length < 4 ||
      new Set(middle.map((position) => address[position])).size < 3)
  ) {
    return [];
  }
  return [...prefix, ...middle, ...suffix];
}

/** Only exact destination and recognized calldata fields become candidates. */
export function outboundAddressTargets(
  to: string | null,
  data: string,
  value: bigint,
): readonly string[] {
  if (to === null) return [];
  const targets = [to];
  if (value === 0n && data.startsWith("0xa9059cbb")) {
    try {
      targets.push(decodeErc20TransferCalldata(data).recipient);
    } catch {
      // Calldata with an unrecognized shape contributes no recipient.
    }
  }
  const authorization = decodeTokenAuthorization(data);
  if (authorization) targets.push(authorization.spender);
  return [...new Set(targets.map((address) => address.toLowerCase()))].filter(
    (address) => address !== ZeroAddress,
  );
}
