/**
 * How a local vault entered the wallet, as observed by the app's own flow entry
 * points (create vs import). The native vault stores the secret material but not
 * this provenance; the app records it so the backup reminder can be keyed to
 * origin instead of nagging every seed vault.
 *
 * Rule (kept in one place, referenced by the home presentation):
 * - A *created* recovery phrase was generated here and has no copy anywhere else,
 *   so a pending backup is worth a reminder.
 * - An *imported* mnemonic, private key, or keystore arrived from a backup the
 *   user already had; prompting for backup would be noise.
 * - Unknown origin (vaults created before this tracking existed) keeps the
 *   historical behavior: the reminder stays visible.
 */
export type VaultBackupOrigin =
  | "created-seed"
  | "created-key"
  | "imported-mnemonic"
  | "imported-key"
  | "imported-keystore";

export const VAULT_BACKUP_ORIGINS: readonly VaultBackupOrigin[] = Object.freeze(
  [
    "created-seed",
    "created-key",
    "imported-mnemonic",
    "imported-key",
    "imported-keystore",
  ],
);

export function revalidateVaultBackupOrigin(
  candidate: unknown,
): VaultBackupOrigin {
  if (
    typeof candidate !== "string" ||
    !(VAULT_BACKUP_ORIGINS as readonly string[]).includes(candidate)
  ) {
    throw new Error(`Unknown vault backup origin: ${String(candidate)}`);
  }
  return candidate as VaultBackupOrigin;
}

/**
 * Whether a pending seed backup should still prompt the user.
 * Only freshly generated recovery phrases qualify; imports and unknown
 * historical vaults behave as before.
 */
export function backupReminderVisible(
  origin: VaultBackupOrigin | undefined,
): boolean {
  return origin === undefined || origin === "created-seed";
}
