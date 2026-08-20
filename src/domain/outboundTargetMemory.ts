import { getAddress, keccak256, toUtf8Bytes, ZeroAddress } from "ethers";

export const OUTBOUND_TARGET_HASH_DOMAIN = "wren.outbound-target-memory.v1";

export function hashOutboundTarget(addressCandidate: unknown): `0x${string}` {
  if (
    typeof addressCandidate !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(addressCandidate)
  )
    throw new Error("Invalid outbound target");
  let address: string;
  try {
    address = getAddress(addressCandidate);
  } catch {
    throw new Error("Invalid outbound target");
  }
  if (address === ZeroAddress) {
    throw new Error("Invalid outbound target");
  }
  return keccak256(
    toUtf8Bytes(`${OUTBOUND_TARGET_HASH_DOMAIN}\u0000${address.toLowerCase()}`),
  ) as `0x${string}`;
}
