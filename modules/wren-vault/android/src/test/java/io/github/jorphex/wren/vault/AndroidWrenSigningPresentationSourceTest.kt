package io.github.jorphex.wren.vault

import java.nio.file.Files
import java.nio.file.Path
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Source regressions for presentation and security boundaries that local JVM tests cannot render. */
class AndroidWrenSigningPresentationSourceTest {
  private val signingFlows = listOf(
    "AndroidSigningFlow.kt",
    "AndroidNativeTransferSigningFlow.kt",
    "AndroidContractCallSigningFlow.kt",
    "AndroidErc20TransferSigningFlow.kt",
    "AndroidEip712V4SigningFlow.kt",
    "AndroidEip7702RevocationSigningFlow.kt",
    "AndroidEarnWorkflowSigningFlow.kt",
  )
  private val protectedDialogFlows = listOf(
    "AndroidSecretFlow.kt",
    "AndroidSigningFlow.kt",
    "AndroidNativeTransferSigningFlow.kt",
    "AndroidContractCallSigningFlow.kt",
    "AndroidErc20TransferSigningFlow.kt",
    "AndroidEip712V3SigningFlow.kt",
    "AndroidEip712V4SigningFlow.kt",
    "AndroidEip1559ReplacementSigningFlow.kt",
    "AndroidEip7702RevocationSigningFlow.kt",
    "AndroidSweepCallSigningFlow.kt",
    "AndroidEarnWorkflowSigningFlow.kt",
  )

  @Test
  fun `protected dialogs attach and detach synchronously across the React boundary`() {
    protectedDialogFlows.forEach { name ->
      val flow = source(name)
      assertTrue(name, flow.contains("showNow(activity.supportFragmentManager"))
      assertFalse(name, flow.contains(".show(activity.supportFragmentManager"))
      assertTrue(name, flow.contains("parentFragmentManager.isStateSaved"))
      assertTrue(name, flow.contains("dismiss()"))
      assertTrue(name, flow.contains("parentFragmentManager.executePendingTransactions()"))
      assertFalse(name, flow.contains("beginTransaction().remove(this)"))
      assertFalse(name, flow.contains("fun closeFromController() = dismissAllowingStateLoss()"))
    }
  }

  @Test
  fun `every signing review uses the Wren secure full-screen grammar`() {
    signingFlows.forEach { name ->
      val flow = source(name)
      assertTrue(name, flow.contains("AndroidWrenSigningUi.DIALOG_THEME"))
      assertTrue(name, flow.contains("AndroidWrenSigningUi.styleDialog"))
      assertTrue(name, flow.contains("AndroidWrenSigningUi.configureFullScreen"))
      assertTrue(name, flow.contains("AndroidWrenSigningUi.root"))
      assertTrue(name, flow.contains("WindowManager.LayoutParams.FLAG_SECURE"))
      assertFalse(name, flow.contains("Theme_DeviceDefault"))
      assertFalse(name, flow.contains("setWindowAnimations(0)"))
      assertFalse(name, flow.contains("Color.rgb("))
      assertFalse(name, flow.contains("Color.WHITE"))
    }
  }

  @Test
  fun `shared grammar is inset aware accessible scrollable and reduced-motion aware`() {
    val ui = source("AndroidWrenSigningUi.kt")
    listOf(
      "Theme_Material_NoActionBar",
      "Color.rgb(7, 9, 7)",
      "Color.rgb(242, 239, 232)",
      "Color.rgb(214, 210, 200)",
      "Color.rgb(151, 145, 127)",
      "Color.rgb(14, 18, 16)",
      "Color.rgb(166, 138, 97)",
      "Color.rgb(223, 131, 119)",
      "setOnApplyWindowInsetsListener",
      "WindowInsets.Type.systemBars()",
      "ScrollView(context)",
      "isFillViewport = true",
      "ViewGroup.LayoutParams.MATCH_PARENT",
      "ViewCompat.setAccessibilityHeading",
      "ViewCompat.setAccessibilityPaneTitle",
      "minHeight = context.dp(48)",
      "setHorizontallyScrolling(false)",
      "Settings.Global.ANIMATOR_DURATION_SCALE",
      "STATE_MOTION_MILLIS = 120L",
      "TACTILE_MOTION_MILLIS = 90L",
      "WrenSecureDialogAnimation",
      "StateListDrawable",
      "LayerDrawable",
      "tactileShape",
      "pressedTactileShape",
      "translationY(context.dp(2).toFloat())",
      "HapticFeedbackConstants.CONFIRM",
      "setActionEnabled",
      "action.alpha = if (enabled) 1f else 0.42f",
      "fun disclosure(",
    ).forEach { required -> assertTrue(required, ui.contains(required)) }
    assertFalse(ui.contains("SECURE REVIEW"))
    assertTrue(ui.windowed("WrenSecureDialogAnimation".length).count { it == "WrenSecureDialogAnimation" } >= 2)
  }

  @Test
  fun `primary human facts precede raw and technical disclosures`() {
    assertOrdered(source("AndroidSigningFlow.kt"), "Unverified requester", "Raw message")
    assertOrdered(source("AndroidNativeTransferSigningFlow.kt"), "transferHero", "Show transaction details")
    assertOrdered(
      source("AndroidContractCallSigningFlow.kt"),
      "Native value",
      "Show technical details",
      "Full calldata",
    )
    assertOrdered(source("AndroidErc20TransferSigningFlow.kt"), "transferHero", "Token contract")
    assertOrdered(source("AndroidEip712V4SigningFlow.kt"), "Primary type:", "Show raw data")
    assertOrdered(
      source("AndroidEip7702RevocationSigningFlow.kt"),
      "This clears the account's current smart-account delegation",
      "Show technical details",
    )
    assertOrdered(source("AndroidEarnWorkflowSigningFlow.kt"), "\"Amount\"", "AndroidWrenSigningUi.notice")
  }

  @Test
  fun `token review uses native catalog labels and flat technical disclosure`() {
    val token = source("AndroidErc20TransferSigningFlow.kt")
    assertContainsAll(
      token,
      "AndroidReviewedTokenPresentationCatalog.symbol",
      "reviewedSymbol ?: \"token units\"",
      "AndroidWrenSigningUi.disclosure",
    )
    assertFalse(token.contains("} tokens\""))
    assertTrue(source("AndroidNativeTransferSigningFlow.kt").contains("AndroidWrenSigningUi.disclosure"))
  }

  @Test
  fun `transfer authentication cancellation preserves the reviewed decision`() {
    val native = source("AndroidNativeTransferSigningFlow.kt")
    val token = source("AndroidErc20TransferSigningFlow.kt")
    for (flow in listOf(native, token)) {
      assertContainsAll(
        flow,
        "BiometricPrompt.ERROR_USER_CANCELED",
        "BiometricPrompt.ERROR_NEGATIVE_BUTTON",
        "BiometricPrompt.ERROR_CANCELED",
        "Authentication cancelled. Review unchanged.",
      )
    }
  }

  @Test
  fun `presentation changes retain capture lifecycle and secret wiping boundaries`() {
    assertContainsAll(
      source("AndroidSigningFlow.kt"),
      "AndroidSigningCaptureApi34.register",
      "override fun interruptForLifecycle()",
      "request.messageBytes.fill(0)",
      "request.addressBytes.fill(0)",
    )
    assertContainsAll(
      source("AndroidNativeTransferSigningFlow.kt"),
      "AndroidNativeTransferCaptureApi34.register",
      "override fun interruptForLifecycle() = settle(\"interrupted\")",
      "rawTransaction.fill(0)",
    )
    assertContainsAll(
      source("AndroidContractCallSigningFlow.kt"),
      "AndroidContractCallCaptureApi34.register",
      "override fun interruptForLifecycle() = settle(\"interrupted\")",
      "rawTransaction.fill(0)",
    )
    assertContainsAll(
      source("AndroidErc20TransferSigningFlow.kt"),
      "AndroidErc20TransferCaptureApi34.register",
      "override fun interruptForLifecycle() = settle(\"interrupted\")",
      "fragment?.dialog?.window?.attributes?.flags",
      "WindowManager.LayoutParams.FLAG_SECURE) != 0",
      "value.rawTransaction.fill(0)",
    )
    assertContainsAll(
      source("AndroidEip712V4SigningFlow.kt"),
      "AndroidEip712CaptureApi34.register",
      "override fun interruptForLifecycle() = settle(\"interrupted\")",
      "request.typedDataBytes.fill(0)",
    )
    assertContainsAll(
      source("AndroidEip7702RevocationSigningFlow.kt"),
      "AndroidEip7702RevocationCaptureApi34.register",
      "captureDetected.set(true)",
      "!captureDetected.get()",
      "override fun interruptForLifecycle() = settle(\"interrupted\")",
      "WindowManager.LayoutParams.FLAG_SECURE",
      "coordinator.cancel(it)",
    )
    assertContainsAll(
      source("AndroidEarnWorkflowSigningFlow.kt"),
      "AndroidEarnWorkflowCaptureApi34.register",
      "override fun interruptForLifecycle() = settle(\"interrupted\")",
      "raw.fill(0)",
    )
  }

  @Test
  fun `distribution signing gates remain independently literal false`() {
    val gates = source("AndroidBuildCapabilities.kt")
    listOf(
      "DISTRIBUTION_PERSONAL_SIGNING_ENABLED",
      "DISTRIBUTION_EIP712_V4_SIGNING_ENABLED",
      "DISTRIBUTION_NATIVE_TRANSFER_SIGNING_ENABLED",
      "DISTRIBUTION_CONTRACT_CALL_SIGNING_ENABLED",
      "DISTRIBUTION_ERC20_TRANSFER_SIGNING_ENABLED",
      "DISTRIBUTION_EIP7702_REVOCATION_SIGNING_ENABLED",
    ).forEach { gate -> assertTrue(gate, gates.contains("const val $gate = false")) }
    assertTrue(gates.contains("val earnWorkflowEnabled: Boolean = qualificationBuild"))
  }

  @Test
  fun `wallet call consent uses the same secure hierarchy without changing its authority`() {
    val review = source("AndroidWalletCallBundleReview.kt")
    assertContainsAll(
      review,
      "AndroidWrenSigningUi.DIALOG_THEME",
      "AndroidWrenSigningUi.styleDialog",
      "AndroidWrenSigningUi.configureFullScreen",
      "AndroidWrenSigningUi.root",
      "AndroidWrenSigningUi.acknowledgment",
      "WindowManager.LayoutParams.FLAG_SECURE",
      "securePresentationActive()",
      "confirmable\"] != false",
      "atomic\"] != false",
    )
    assertOrdered(review, "Amount", "To", "Data", "raw value", "full calldata")
    assertTrue(review.contains("AndroidWrenSigningUi.fact"))
    assertFalse(review.contains("Color.rgb("))
    assertFalse(review.contains("Color.WHITE"))
    assertFalse(review.contains("Button(activity).apply"))
  }

  @Test
  fun `secret displays share Wren constants recheck secure windows and clear numbered grids`() {
    val android = source("AndroidSecretFlow.kt")
    assertContainsAll(
      android,
      "AndroidWrenSigningUi.DIALOG_THEME",
      "AndroidWrenSigningUi.styleDialog",
      "AndroidWrenSigningUi.configureFullScreen",
      "val WREN_CANVAS: Int = AndroidWrenSigningUi.canvas",
      "AndroidWrenSigningUi.uiTypeface",
      "AndroidKeystoreAuthentication.acceptsCrypto(cipher, result)",
      "AndroidKeystoreAuthentication.acceptsPrompt(result)",
      "secureWindowActive()",
      "private fun secureWindowActive()",
      "private fun mnemonicGrid",
      "chunked(2)",
      "ForegroundColorSpan(WREN_TEXT_MUTED)",
      "TypefaceSpan(\"monospace\")",
      "contentDescription = \"Word \$position, \$word\"",
      "12 -> IntArray(12) { it }",
      "val sampleSize = 6",
      "secureRandom.nextInt(wordCount)",
      "recoveryWordViews.clear()",
      "InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD",
      "InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS",
      "EditorInfo.IME_FLAG_NO_EXTRACT_UI",
      "IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS",
      "clearOwnedPrivateKeyClipboard()",
      "allowPaste = true",
    )
    assertFalse(android.contains("Color.rgb("))
    assertFalse(android.contains("Typeface.create("))
    val verification = android.substring(android.indexOf("private fun showBackupVerification()"))
      .substringBefore("private fun startBackupComparison()")
    assertContainsAll(
      verification,
      "singleWord = true",
      "chunked(columns)",
      "EditorInfo.IME_ACTION_NEXT",
      "nextFocusForwardId",
    )
    assertFalse(verification.contains("inputType ="))

    val ios = repositoryFile("modules/wren-vault/ios/IOSSecretFlowController.swift")
    assertContainsAll(
      ios,
      "private var recoveryWordLabels: [UILabel] = []",
      "private func mnemonicGrid(_ phrase: String)",
      "stride(from: 0, to: words.count, by: 2)",
      "let display = NSMutableAttributedString(",
      ".foregroundColor: Self.wrenTextMuted",
      "UIFont.monospacedSystemFont(",
      "label.accessibilityLabel = \"Word \\(position + 1)\"",
      "recoveryWordLabels.removeAll(keepingCapacity: false)",
      "recoveryWordLabels.contains",
      "return \"0x\" + buffer.map { String(format: \"%02x\", \$0) }.joined()",
    )
  }

  @Test
  fun `expired timed authorization reclaims coordinator ownership and generated key material`() {
    val coordinator = source("AndroidVaultCoordinator.kt")
    val timedCreate = coordinator
      .substring(coordinator.indexOf("fun authorizeTimedCreate("))
      .substringBefore("fun finishCreate(")
    assertContainsAll(
      timedCreate,
      "SystemClock.elapsedRealtime() >= operation.expiresAtElapsedRealtime",
      "operation.cancelled.set(true)",
      "state = State.Idle",
      "AndroidVaultCryptography.deleteKey(operation.vaultId)",
      "maintenance.blockAdmission()",
      "AndroidVaultCoordinatorFailure.CleanupFailed",
    )
    val timedOpen = coordinator
      .substring(coordinator.indexOf("fun authorizeTimedOpen("))
      .substringBefore("fun finishDeriveEvmAddress(")
    assertContainsAll(
      timedOpen,
      "SystemClock.elapsedRealtime() >= operation.expiresAtElapsedRealtime",
      "operation.cancelled.set(true)",
      "state = State.Idle",
    )
  }

  @Test
  fun `open prompt terminal errors release both exact coordinator tickets before retry UI`() {
    val flow = source("AndroidSecretFlow.kt")
    val authenticateOpen = flow
      .substring(flow.indexOf("private fun authenticateOpen("))
      .substringBefore("private fun authenticate(")
    assertContainsAll(
      authenticateOpen,
      "onAuthenticationError = {",
      "timedOpenAuthorization?.let(coordinator::cancel)",
      "timedOpenAuthorization = null",
      "openAuthorization?.let(coordinator::cancel)",
      "openAuthorization = null",
      "onAuthenticationError?.invoke() ?: reject(Failure.AUTHENTICATION)",
    )
  }

  private fun assertContainsAll(source: String, vararg fragments: String) {
    fragments.forEach { fragment -> assertTrue(fragment, source.contains(fragment)) }
  }

  private fun assertOrdered(source: String, vararg fragments: String) {
    var prior = -1
    fragments.forEach { fragment ->
      val next = source.indexOf(fragment)
      assertTrue("missing or out-of-order: $fragment", next > prior)
      prior = next
    }
  }

  private fun source(name: String): String {
    return repositoryFile("modules/wren-vault/android/src/main/java/io/github/jorphex/wren/vault/$name")
  }

  private fun repositoryFile(relativePath: String): String {
    var current: Path? = Path.of(System.getProperty("user.dir")).toAbsolutePath()
    while (current != null) {
      val candidate = current.resolve(relativePath)
      if (Files.isRegularFile(candidate)) return String(Files.readAllBytes(candidate), Charsets.UTF_8)
      current = current.parent
    }
    error("repository source not found: $relativePath")
  }
}
