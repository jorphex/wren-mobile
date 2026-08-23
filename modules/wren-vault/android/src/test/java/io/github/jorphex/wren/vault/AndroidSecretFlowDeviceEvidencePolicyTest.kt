package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertTrue
import org.junit.Test

/** Regression checks for native-only secret entry, recovery copy, setup, and admission evidence. */
class AndroidSecretFlowDeviceEvidencePolicyTest {
  @Test fun `secret inputs retain normal Android Paste while copy cut and share stay disabled`() {
    val flow = source("AndroidSecretFlow.kt")

    assertContainsAll(
      flow,
      "internal class AndroidSecretEditText(",
      "private val maxPasteUtf8Bytes: Int",
      "isLongClickable = true",
      "?.getItemAt(0)",
      "isSaveEnabled = false",
      "freezesText = false",
      "IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS",
      "customSelectionActionModeCallback",
      "customInsertionActionModeCallback",
      "ensurePasteAction(menu)",
      "menu.findItem(android.R.id.paste)",
      "clipboardHasPrimaryClip()",
      "override fun performLongClick()",
      "startActionMode(secretActionModeCallback, ActionMode.TYPE_FLOATING)",
      "override fun onTextContextMenuItem",
      "override fun onKeyShortcut",
      "override fun performAccessibilityAction",
      "pasteFromSystemClipboard()",
      "override fun onActionItemClicked",
      "mode?.finish()",
      "return true",
      "editable.replace(lower, maxOf(start, end), pasted)",
      "Clipboard text is too long for this secure field.",
      "android.R.id.copy",
      "android.R.id.cut",
      "android.R.id.shareText",
      "Intent.ACTION_PROCESS_TEXT",
      "actions.removeItem(actions.getItem(index).itemId)",
    )
    assertTrue(!flow.contains("Paste from clipboard"))
    assertTrue(!flow.contains("replaceFromWrenPaste"))
    assertTrue(!flow.contains("coerceToText"))
  }

  @Test fun `private key copy is native revealed sensitive bounded and ownership guarded`() {
    val flow = source("AndroidSecretFlow.kt")
    val module = source("WrenVaultModule.kt")

    assertContainsAll(
      flow,
      "Copy private key",
      "Copy puts your private key on the system clipboard.",
      "if (privateKey == CONCEALED_PRIVATE_KEY || !secureWindowActive())",
      "ClipData.newPlainText(label, privateKey)",
      "ClipDescription.EXTRA_IS_SENSITIVE",
      "PRIVATE_KEY_CLIPBOARD_TIMEOUT_MILLIS = 60_000L",
      "AndroidPrivateKeyClipboardOwner.claim(",
      "AndroidPrivateKeyClipboardOwner.requestClear(label)",
      "MessageDigest.isEqual",
      "Private key copied.",
      "It may remain after you leave Wren.",
      "Replace or clear it when finished.",
      "clearOwnedPrivateKeyClipboard()",
      "clearUiSecrets()",
    )
    assertContainsAll(
      module,
      "OnUserLeavesActivity",
      "AndroidPrivateKeyClipboardOwner.clearBeforeUserLeaves()",
      "AndroidPrivateKeyClipboardOwner.clearAtBackground()",
      "AndroidPrivateKeyClipboardOwner.retryClear()",
    )
    assertContainsAll(
      flow,
      "fun clearBeforeUserLeaves()",
      "if (label != null) clearIfOwned()",
      "fun clearAtBackground()",
      "if (label != null) clearIfOwned()",
    )
    val recovery = flow.substringAfter("private fun showRecovery(")
      .substringBefore("private fun showBackupPhrase")
    assertTrue(recovery.contains("if (privateKey)"))
    assertTrue(recovery.contains("privateKeyDisplaySurface(activity, value)"))
    assertTrue(recovery.contains("Copy private key"))
    assertTrue(recovery.contains("Mnemonics deliberately"))
  }

  @Test fun `all create cancellation checks cleanup and blocks retry until maintenance`() {
    val flow = source("AndroidSecretFlow.kt")
    val coordinator = source("AndroidVaultCoordinator.kt")
    val module = source("WrenVaultModule.kt")
    assertContainsAll(
      flow,
      "private fun cancelPendingCreate(): Boolean",
      "if (createdSeedOutcome == null && !cancelPendingCreate())",
      "if (!cancelPendingCreate()) reject(Failure.FAILED)",
      "val terminalFailure = if (cancelPendingCreate()) failure else Failure.FAILED",
    )
    assertContainsAll(
      coordinator,
      "private val maintenance = AndroidVaultMaintenanceState()",
      "state !== State.Idle || maintenance.isRequired()",
      "maintenance.blockAdmission()",
      ".let(maintenance::recordReconciliation)",
    )
    assertContainsAll(
      module,
      "snapshot.reconciled",
      "AndroidSecretFlowCreateAdmissionPolicy.evaluate(",
      "E_SECRET_FLOW_RECONCILIATION_REQUIRED",
      "E_SECRET_FLOW_MAINTENANCE_REQUIRED",
    )
    val admission = module.substringAfter("val createsOrImports = when (parsed)")
      .substringBefore("AndroidSecretFlowController(")
    assertTrue(admission.contains("activeCoordinator.maintenanceRequired()"))
    assertTrue(!admission.contains("activeCoordinator.reconcileInventory("))
    val deletion = coordinator.substringAfter("fun deleteVault(vaultId: String)")
      .substringBefore("private fun <T> finishOpen")
    assertContainsAll(
      deletion,
      ".let(maintenance::recordDeletion)",
    )
  }

  @Test fun `new seed visibly enters durable backup and cancellation returns its public result`() {
    val flow = source("AndroidSecretFlow.kt")

    assertContainsAll(
      flow,
      "Wallet created — back it up",
      "createdSeedOutcome = outcome",
      "backupVaultId = committed.vaultId",
      "dialogView(backupWarningScreen(activity, createdDuringThisFlow = true))",
      "resolve(createdSeedOutcome ?: mapOf(\"outcome\" to \"cancelled\"))",
      "resolve(createdSeedOutcome ?: mapOf(\"outcome\" to \"completed\"))",
      "createdSeedOutcome?.let(::resolve) ?: interrupt(Failure.INTERRUPTED)",
      "createdSeedOutcome?.let {",
      "resolve(it)",
      "Your wallet is stored securely. You can finish the backup later in Wren.",
    )
  }

  @Test fun `recovery phrase generation has its own public failure category`() {
    val flow = source("AndroidSecretFlow.kt")
    val creation = flow.substringAfter("private fun startCreateSeed()")
      .substringBefore("private fun startGeneratePrivateKey()")

    assertContainsAll(
      creation,
      "is AndroidVaultPlaintextResult.Failed -> reject(Failure.MNEMONIC_GENERATION)",
    )
    assertContainsAll(
      flow,
      "MNEMONIC_GENERATION(",
      "E_SECRET_FLOW_MNEMONIC_GENERATION",
      "Recovery phrase generation failed. No wallet was added. Try again.",
    )
  }

  @Test fun `generated private key uses a stable multiline surface and explicit clipboard control`() {
    val flow = source("AndroidSecretFlow.kt")
    val generated = flow.substringAfter("private fun showGeneratedPrivateKey(")
      .substringBefore("private fun showGeneratedPrivateKeyVerification()")
    val verification = flow.substringAfter("private fun showGeneratedPrivateKeyVerification()")
      .substringBefore("private fun showGeneratedPrivateKeyDiscardConfirmation()")
    val displaySurface = flow.substringAfter("private fun privateKeyDisplaySurface(")
      .substringBefore("private companion object")

    assertContainsAll(
      generated,
      "privateKeyDisplaySurface(activity, CONCEALED_PRIVATE_KEY)",
      "button(activity, \"Copy\"",
      "copyPrivateKeyToClipboard(generated.displayHex())",
      "if (copyPrivateKeyToClipboard(generated.displayHex()))",
      "continueButton.isEnabled = true",
      "scheduleRecoveryTimeout()",
      "Copy puts the key on the system clipboard. Clear it when finished.",
      "Copy private key to the system clipboard. It may remain after you leave Wren.",
      "val keyActions = LinearLayout(activity)",
      "orientation = LinearLayout.HORIZONTAL",
      "addView(keyActions)",
    )
    assertContainsAll(
      displaySurface,
      "privateKeyDisplayGeometry(",
      "setSingleLine(false)",
      "setHorizontallyScrolling(false)",
      "ellipsize = null",
      "minLines = geometry.minimumLines",
    )
    assertTrue(!generated.contains("copyRegion"))
    assertTrue(!generated.contains("HorizontalScrollView"))
    assertTrue(!generated.contains("addView(copyButton)\n      addView(button"))
    assertTrue(!generated.contains("copyButton.isEnabled = false"))
    assertTrue(!generated.contains("copyButton.visibility"))
    assertContainsAll(
      verification,
      "written or copied backup",
      "allowPaste = true",
    )
    assertTrue(!generated.contains("clearOwnedPrivateKeyClipboard()"))
    assertTrue(!verification.contains("clearOwnedPrivateKeyClipboard()"))
    val commit = flow.substringAfter("private fun startGeneratedPrivateKeyCommit()")
      .substringBefore("private fun startKeystorePicker()")
    assertTrue(
      commit.indexOf("clearOwnedPrivateKeyClipboard()") <
        commit.indexOf("authenticateCreate(\"Authorize private-key creation\""),
    )
  }

  @Test fun `generated secret outcomes stay reachable truthful and exposure timed`() {
    val flow = source("AndroidSecretFlow.kt")
    val generated = flow.substringAfter("private fun showGeneratedPrivateKey(")
      .substringBefore("private fun startGeneratedPrivateKeyCommit()")
    val phrase = flow.substringAfter("private fun showBackupPhrase(")
      .substringBefore("private fun startBackupComparison()")
    val timeout = flow.substringAfter("private fun scheduleRecoveryTimeout()")
      .substringBefore("private fun recoveryTimeoutMillis()")

    assertContainsAll(
      generated,
      "rootWithPinnedActions(activity, actionCount = 2)",
      "Discard account",
      "showGeneratedPrivateKeyDiscardConfirmation",
      "Discard this account?",
      "This private key has not been stored.",
      "destructive = true",
    )
    assertContainsAll(
      flow,
      "setOnKeyListener",
      "controller?.interceptGeneratedPrivateKeyBack() == true",
      "fun interceptGeneratedPrivateKeyBack(): Boolean",
      "pendingGeneratedPrivateKeyAddress",
      "fragment?.isCancelable = false",
      "fragment?.isCancelable = true",
    )
    assertContainsAll(
      phrase,
      "rootWithPinnedActions(activity, actionCount = 2)",
      "Finish backup later",
    )
    assertContainsAll(
      timeout,
      "recoveryAccessActive = true",
      "recoveryText ?: fragment?.view",
      "if (!settled.get() && recoveryAccessActive) reject(Failure.INTERRUPTED)",
      "recoveryAccessActive = false",
    )
  }

  @Test fun `replacing a native secret state redispatches system bars`() {
    val flow = source("AndroidSecretFlow.kt")
    val replacement = flow.substringAfter("fun replaceContent(content: android.view.View)")
      .substringBefore("fun openKeystoreDocument()")

    assertContainsAll(replacement, "addView(content)", "ViewCompat.requestApplyInsets(content)")
    assertTrue(
      replacement.indexOf("addView(content)") <
        replacement.indexOf("ViewCompat.requestApplyInsets(content)"),
    )
  }

  @Test fun `recoverable inventory excludes every native create and import request`() {
    val module = source("WrenVaultModule.kt")
    assertContainsAll(
      module,
      "val createsOrImports = when (parsed)",
      "is AndroidSecretFlowRequest.CreateSeed",
      "AndroidSecretFlowRequest.CreatePrivateKey",
      "AndroidSecretFlowRequest.ImportMnemonic",
      "AndroidSecretFlowRequest.ImportPrivateKey",
      "AndroidSecretFlowRequest.ImportKeystore",
      "AndroidSecretFlowCreateAdmissionPolicy.evaluate(",
      "recoverableVaultIds.isNotEmpty() -> AndroidSecretFlowCreateAdmission.RECOVERY_REQUIRED",
      "E_SECRET_FLOW_RECOVERY_REQUIRED",
    )
  }

  @Test fun `irrecoverable interrupted wallet requires authenticated explicit discard`() {
    val flow = source("AndroidSecretFlow.kt")
    val coordinator = source("AndroidVaultCoordinator.kt")
    assertContainsAll(
      flow,
      "This wallet cannot be recovered",
      "Discard unusable wallet",
      "authenticateDeviceOwner(\"Authorize unusable wallet removal\")",
      "coordinator.deleteVault(vaultId)",
      "VaultCryptoFailure.KEY_UNAVAILABLE",
      "VaultCryptoFailure.KEY_INVALIDATED",
      "VaultCryptoFailure.AUTHENTICATION_FAILED",
    )
    val deletion = coordinator.substringAfter("fun deleteVault(vaultId: String)")
      .substringBefore("private fun <T> finishOpen")
    assertTrue(deletion.indexOf("store::delete") < deletion.indexOf("AndroidVaultCryptography::deleteKey"))
  }

  @Test fun `raw imports check the current public address snapshot before encrypted commit`() {
    val flow = source("AndroidSecretFlow.kt")
    val coordinator = source("AndroidVaultCoordinator.kt")
    val module = source("WrenVaultModule.kt")

    assertTrue(flow.contains("preCommitAdmission = importedAddressAdmission"))
    assertContainsAll(
      coordinator,
      "preCommitAdmission: ((ByteBuffer) -> AndroidVaultAddressAdmissionState)? = null",
      "val admission = preCommitAdmission?.invoke(address)",
      "cleanup.reason == AndroidVaultCoordinatorFailure.CleanupFailed",
      "AndroidVaultCreateWithAddressResult.Rejected(admission)",
    )
    assertTrue(
      coordinator.indexOf("preCommitAdmission?.invoke(address)") <
        coordinator.indexOf("finishClaimedCreateBuffer(operation, secret)"),
    )
    assertContainsAll(
      module,
      "vaultSnapshots.current() !== snapshot -> AndroidVaultAddressAdmissionState.STALE",
      "AndroidSeedChildDerivationPublicAddress.checksummed(address).lowercase() in snapshot.occupiedAddresses",
    )
  }

  private fun assertContainsAll(source: String, vararg fragments: String) {
    fragments.forEach { fragment -> assertTrue(fragment, source.contains(fragment)) }
  }

  private fun source(name: String): String {
    var current: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath()
    while (current != null) {
      val candidate = current.resolve(
        "modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/$name",
      )
      if (Files.isRegularFile(candidate)) return String(Files.readAllBytes(candidate), Charsets.UTF_8)
      current = current.parent
    }
    error("repository source not found: $name")
  }
}
