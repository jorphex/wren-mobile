package io.github.jorphex.wren.vault

/**
 * Compile-time product boundary.
 *
 * Distribution capabilities remain independent literal false values. The separately named,
 * package-suffixed qualification build may exercise native flows without making a release APK
 * capable of storing secrets or signing.
 */
internal object AndroidBuildCapabilities {
  const val DISTRIBUTION_SECRET_FLOWS_ENABLED = false
  /** Web3 V3 file/password import is independently closed in ordinary builds. */
  const val DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED = false
  const val DISTRIBUTION_SEED_DERIVATION_ENABLED = false
  const val DISTRIBUTION_PERSONAL_SIGNING_ENABLED = false
  const val DISTRIBUTION_EIP712_V3_SIGNING_ENABLED = false
  const val DISTRIBUTION_EIP712_V4_SIGNING_ENABLED = false
  const val DISTRIBUTION_NATIVE_TRANSFER_SIGNING_ENABLED = false
  /** User-fee review remains a distinct capability from each automatic-fee rail. */
  const val DISTRIBUTION_EIP1559_FEE_EDIT_ENABLED = false
  const val DISTRIBUTION_CONTRACT_CALL_SIGNING_ENABLED = false
  /** EIP-5792 sequential calls have a separately literal-false distribution gate. */
  const val DISTRIBUTION_WALLET_CALL_SIGNING_ENABLED = false
  const val DISTRIBUTION_ERC20_TRANSFER_SIGNING_ENABLED = false
  const val DISTRIBUTION_EIP7702_REVOCATION_SIGNING_ENABLED = false
  /** Dedicated replacement review is independently closed in ordinary distribution builds. */
  const val DISTRIBUTION_EIP1559_REPLACEMENT_SIGNING_ENABLED = false
  /** Sequential Sweep calls have a separate, exact review boundary. */
  const val DISTRIBUTION_SWEEP_CALL_SIGNING_ENABLED = false

  val qualificationBuild: Boolean = BuildConfig.WREN_QUALIFICATION_BUILD
  val secretFlowsEnabled: Boolean = DISTRIBUTION_SECRET_FLOWS_ENABLED || qualificationBuild
  val web3KeystoreImportEnabled: Boolean =
    DISTRIBUTION_WEB3_KEYSTORE_IMPORT_ENABLED || qualificationBuild
  val seedDerivationEnabled: Boolean = DISTRIBUTION_SEED_DERIVATION_ENABLED || qualificationBuild
  val personalSigningEnabled: Boolean = DISTRIBUTION_PERSONAL_SIGNING_ENABLED || qualificationBuild
  val eip712V3SigningEnabled: Boolean = DISTRIBUTION_EIP712_V3_SIGNING_ENABLED || qualificationBuild
  val eip712V4SigningEnabled: Boolean = DISTRIBUTION_EIP712_V4_SIGNING_ENABLED || qualificationBuild
  val nativeTransferSigningEnabled: Boolean =
    DISTRIBUTION_NATIVE_TRANSFER_SIGNING_ENABLED || qualificationBuild
  val eip1559FeeEditEnabled: Boolean =
    DISTRIBUTION_EIP1559_FEE_EDIT_ENABLED || qualificationBuild
  val contractCallSigningEnabled: Boolean =
    DISTRIBUTION_CONTRACT_CALL_SIGNING_ENABLED || qualificationBuild
  val walletCallSigningEnabled: Boolean =
    DISTRIBUTION_WALLET_CALL_SIGNING_ENABLED || qualificationBuild

  val erc20TransferSigningEnabled: Boolean =
    DISTRIBUTION_ERC20_TRANSFER_SIGNING_ENABLED || qualificationBuild
  val eip7702RevocationSigningEnabled: Boolean =
    DISTRIBUTION_EIP7702_REVOCATION_SIGNING_ENABLED || qualificationBuild
  /** Qualification flag is intentionally separate from all transfer/call signing gates. */
  val eip1559ReplacementSigningEnabled: Boolean =
    DISTRIBUTION_EIP1559_REPLACEMENT_SIGNING_ENABLED || qualificationBuild
  val sweepCallSigningEnabled: Boolean =
    DISTRIBUTION_SWEEP_CALL_SIGNING_ENABLED || qualificationBuild
  /** Earn stays independently gated, but qualification may exercise its bounded workflow. */
  val earnWorkflowEnabled: Boolean = qualificationBuild
}
