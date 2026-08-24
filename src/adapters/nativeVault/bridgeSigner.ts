export type NativeBridgeSigner =
  | Readonly<{
      id: string;
      type: "seed";
      address: string;
      vaultId: string;
      derivationPath: string;
    }>
  | Readonly<{
      id: string;
      type: "private-key";
      address: string;
      vaultId: string;
    }>;

/**
 * Expo's Kotlin bridge does not admit a null value where a nested map value is
 * converted as an Object. Seed signers carry their path; standalone private
 * keys omit the field completely, matching the native admission contract.
 */
export function encodeNativeBridgeSigner(signer: {
  readonly id: string;
  readonly type: "seed" | "private-key";
  readonly address: string;
  readonly vaultId: string;
  readonly derivationPath: string | null;
}): NativeBridgeSigner {
  const common = {
    id: signer.id,
    address: signer.address,
    vaultId: signer.vaultId,
  };
  if (signer.type === "seed") {
    if (typeof signer.derivationPath !== "string") {
      throw new Error("Seed signer is missing its derivation path");
    }
    return Object.freeze({
      ...common,
      type: "seed" as const,
      derivationPath: signer.derivationPath,
    });
  }
  if (signer.derivationPath !== null) {
    throw new Error("Private-key signer must not have a derivation path");
  }
  return Object.freeze({ ...common, type: "private-key" as const });
}
