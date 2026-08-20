package io.github.jorphex.wren.vault

import android.app.KeyguardManager
import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.text.Editable
import android.text.TextWatcher
import android.view.Gravity
import android.view.inputmethod.EditorInfo
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.biometric.BiometricPrompt
import androidx.biometric.BiometricManager
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import java.nio.ByteBuffer
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.Locale
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

/** Request data is public only. Secret text is collected in the native DialogFragment. */
internal sealed interface AndroidSecretFlowRequest {
  data class CreateSeed(val wordCount: Int) : AndroidSecretFlowRequest

  data object ImportMnemonic : AndroidSecretFlowRequest

  data object ImportPrivateKey : AndroidSecretFlowRequest

  data class RevealMnemonic(val vaultId: String) : AndroidSecretFlowRequest

  data class RevealPrivateKey(val vaultId: String) : AndroidSecretFlowRequest

  data class RecoverInterrupted(val vaultId: String) : AndroidSecretFlowRequest

  data class VerifySeedBackup(val vaultId: String) : AndroidSecretFlowRequest

  /** Public identifier only; native owns confirmation and fresh device authentication. */
  data class DeleteVault(val vaultId: String) : AndroidSecretFlowRequest
}

internal object AndroidSecretFlowRequestParser {
  fun parse(value: Map<String, Any?>): AndroidSecretFlowRequest? = when (value["kind"] as? String) {
    "createSeed" -> if (value.keys == setOf("kind", "wordCount")) when (exactInt(value["wordCount"] as? Number)) {
      12 -> AndroidSecretFlowRequest.CreateSeed(12)
      24 -> AndroidSecretFlowRequest.CreateSeed(24)
      else -> null
    } else null
    "importMnemonic" -> if (value.keys == setOf("kind")) AndroidSecretFlowRequest.ImportMnemonic else null
    "importPrivateKey" -> if (value.keys == setOf("kind")) AndroidSecretFlowRequest.ImportPrivateKey else null
    "revealMnemonic" -> if (value.keys == setOf("kind", "vaultId")) (value["vaultId"] as? String)
      ?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?.let(AndroidSecretFlowRequest::RevealMnemonic) else null
    "revealPrivateKey" -> if (value.keys == setOf("kind", "vaultId")) (value["vaultId"] as? String)
      ?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?.let(AndroidSecretFlowRequest::RevealPrivateKey) else null
    "recoverInterrupted" -> if (value.keys == setOf("kind", "vaultId")) (value["vaultId"] as? String)
      ?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?.let(AndroidSecretFlowRequest::RecoverInterrupted) else null
    "verifySeedBackup" -> if (value.keys == setOf("kind", "vaultId")) (value["vaultId"] as? String)
      ?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?.let(AndroidSecretFlowRequest::VerifySeedBackup) else null
    "deleteVault" -> if (value.keys == setOf("kind", "vaultId")) (value["vaultId"] as? String)
      ?.takeIf(AndroidVaultCryptography::isValidVaultId)
      ?.let(AndroidSecretFlowRequest::DeleteVault) else null
    else -> null
  }

  private fun exactInt(value: Number?): Int? {
    val number = value?.toDouble() ?: return null
    if (!number.isFinite() || number != number.toInt().toDouble()) return null
    return number.toInt()
  }
}

/**
 * The fragment is recreated with only [sessionId] in its Bundle. Secret inputs and decrypted
 * recovery bytes never enter a Bundle, Intent, saved state, JavaScript, clipboard, or logging.
 */
internal class AndroidSecretFlowFragment : DialogFragment() {
  private var controller: AndroidSecretFlowController? = null

  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(
    requireContext(),
    android.R.style.Theme_DeviceDefault_NoActionBar,
  ).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    it.window?.setWindowAnimations(0)
    it.setCanceledOnTouchOutside(false)
  }

  override fun onCreateView(
    inflater: android.view.LayoutInflater,
    container: android.view.ViewGroup?,
    savedInstanceState: Bundle?,
  ): android.view.View? {
    val sessionId = requireArguments().getString(ARG_SESSION_ID) ?: return null
    val active = AndroidSecretFlowRegistry.find(sessionId) ?: return null
    controller = active
    return FrameLayout(requireContext()).apply {
      addView(active.createView(requireContext(), this@AndroidSecretFlowFragment))
    }
  }

  override fun onStart() {
    super.onStart()
    dialog?.window?.apply {
      addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
    }
  }

  override fun onCancel(dialog: android.content.DialogInterface) {
    controller?.cancelByUser()
    super.onCancel(dialog)
  }

  override fun onDismiss(dialog: android.content.DialogInterface) {
    // A dismissal without Back/Cancel is a system interruption, not a user decision.
    controller?.dismissedUnexpectedly()
    super.onDismiss(dialog)
  }

  fun closeFromController() {
    dismissAllowingStateLoss()
  }

  fun replaceContent(content: android.view.View) {
    (view as? android.view.ViewGroup)?.apply {
      removeAllViews()
      addView(content)
    }
  }

  companion object {
    private const val ARG_SESSION_ID = "wren.secret-flow.session-id"

    fun show(activity: FragmentActivity, sessionId: String): AndroidSecretFlowFragment {
      val fragment = AndroidSecretFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.show(activity.supportFragmentManager, "wren.secret-flow.$sessionId")
      return fragment
    }
  }
}

/** Main-thread owner of one DialogFragment, one Expo Promise, and one vault coordinator operation. */
internal class AndroidSecretFlowController(
  private val activity: FragmentActivity,
  private val coordinator: AndroidVaultCoordinator,
  private val backupMarkers: AndroidVaultBackupMarkerStore,
  private val request: AndroidSecretFlowRequest,
  private val promise: Promise,
  private val onSettled: () -> Unit,
  private val onDeleteAuthorized: (String) -> Unit,
) {
  val sessionId: String = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private var fragment: AndroidSecretFlowFragment? = null
  private var createAuthorization: AndroidVaultCreateAuthorization? = null
  private var openAuthorization: AndroidVaultOpenAuthorization? = null
  private var biometricPrompt: BiometricPrompt? = null
  private var pendingSecretInput: ByteBuffer? = null
  private var stopCaptureProtection: (() -> Unit)? = null
  private var input: EditText? = null
  private var recoveryText: TextView? = null
  private var backupAcknowledged = false
  private var backupVaultId: String? = null
  private var sampledWordPositions: IntArray? = null
  private var verificationInputs: List<EditText> = emptyList()
  private var verificationFailures = 0
  private val mainHandler = Handler(Looper.getMainLooper())
  private var recoveryWarning: Runnable? = null
  private var recoveryTimeout: Runnable? = null

  fun present() {
    if (!isDeviceSecure(activity)) {
      reject(Failure.DEVICE_LOCK_REQUIRED)
      return
    }
    AndroidSecretFlowRegistry.register(this)
    registerCaptureProtection()
    try {
      fragment = AndroidSecretFlowFragment.show(activity, sessionId)
    } catch (_: IllegalStateException) {
      AndroidSecretFlowRegistry.remove(sessionId)
      reject(Failure.INTERRUPTED)
    }
  }

  fun createView(context: Context, fragment: AndroidSecretFlowFragment): android.view.View {
    this.fragment = fragment
    return when (request) {
      is AndroidSecretFlowRequest.CreateSeed -> actionScreen(
        context,
        "Create your wallet",
        "You control the keys. Wren cannot recover them.",
        "Create wallet",
        ::startCreateSeed,
      )
      AndroidSecretFlowRequest.ImportMnemonic -> importScreen(
        context,
        "Import recovery phrase",
        "Never share your phrase. Wren cannot recover it if lost.",
        false,
      )
      AndroidSecretFlowRequest.ImportPrivateKey -> importScreen(
        context,
        "Import private key",
        "Never share your key. Wren cannot recover it if lost.",
        true,
      )
      is AndroidSecretFlowRequest.RevealMnemonic -> actionScreen(
        context,
        "Reveal recovery phrase?",
        "Anyone who sees it can access your wallet. Keep it private.",
        "Reveal",
        ::startRevealMnemonic,
      )
      is AndroidSecretFlowRequest.RevealPrivateKey -> actionScreen(
        context,
        "Reveal private key?",
        "Anyone who sees it can access your wallet. Keep it private.",
        "Reveal",
        ::startRevealPrivateKey,
      )
      is AndroidSecretFlowRequest.RecoverInterrupted -> actionScreen(
        context,
        "Finish wallet setup",
        "Your wallet is stored securely. Setup was interrupted.",
        "Continue setup",
        ::startRecoverInterrupted,
      )
      is AndroidSecretFlowRequest.VerifySeedBackup -> backupWarningScreen(context)
      is AndroidSecretFlowRequest.DeleteVault -> deleteWarningScreen(context)
    }
  }

  fun cancelByUser() {
    clearUiSecrets()
    createAuthorization?.let(coordinator::cancel)
    openAuthorization?.let(coordinator::cancel)
    resolve(mapOf("outcome" to "cancelled"))
  }

  fun dismissedUnexpectedly() {
    if (!settled.get()) interrupt(Failure.INTERRUPTED)
  }

  fun interruptForLifecycle() = interrupt(Failure.INTERRUPTED)

  private fun actionScreen(
    context: Context,
    title: String,
    body: String,
    action: String,
    onAction: () -> Unit,
  ): android.view.View = root(context) {
    addView(label(context, title, 26))
    addView(label(context, body, 17))
    addView(button(context, action, onAction))
    addView(button(context, "Cancel", ::cancelByUser, secondary = true))
  }

  private fun importScreen(
    context: Context,
    title: String,
    body: String,
    privateKey: Boolean,
  ): android.view.View = root(context) {
    addView(label(context, title, 26))
    addView(label(context, body, 17))
    val field = hardenedSecretInput(context, privateKey)
    field.setOnEditorActionListener { _, actionId, _ ->
      if (actionId != EditorInfo.IME_ACTION_DONE) return@setOnEditorActionListener false
      if (privateKey) startImportPrivateKey() else startImportMnemonic()
      true
    }
    input = field
    addView(label(context, if (privateKey) "Private key" else "Recovery phrase", 16).apply {
      labelFor = field.id
    })
    addView(field)
    addView(button(context, "Import", {
      if (privateKey) startImportPrivateKey() else startImportMnemonic()
    }))
    addView(button(context, "Cancel", ::cancelByUser, secondary = true))
  }

  private fun backupWarningScreen(context: Context): android.view.View = root(context) {
    addView(label(context, "Back up your recovery phrase", 26))
    addView(label(
      context,
      "Your recovery phrase controls your funds. Anyone who sees it can take them. Wren never sees it and cannot recover it.",
      17,
    ))
    val acknowledgement = CheckBox(context).apply {
      text = "I understand that anyone who sees my phrase can take my funds."
      setTextColor(Color.WHITE)
      minHeight = dp(48)
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = dp(12) }
    }
    val show = button(context, "Show my phrase", ::startBackupReveal).apply { isEnabled = false }
    acknowledgement.setOnCheckedChangeListener { _, checked ->
      backupAcknowledged = checked
      show.isEnabled = checked
    }
    addView(acknowledgement)
    addView(show)
    addView(button(context, "Cancel", ::cancelByUser, secondary = true))
  }

  private fun deleteWarningScreen(context: Context): android.view.View = root(context) {
    addView(label(context, "Permanently delete vault?", 26))
    addView(label(
      context,
      "This permanently deletes this vault and all accounts in it on this device. It does not delete blockchain funds or activity. Wren cannot recover the deleted secret.",
      17,
    ))
    val acknowledgement = CheckBox(context).apply {
      text = "I understand this permanently deletes the vault and cannot be undone."
      setTextColor(Color.WHITE)
      minHeight = dp(48)
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = dp(12) }
    }
    val remove = button(context, "Delete vault permanently", ::startDeleteVault, destructive = true).apply {
      isEnabled = false
    }
    acknowledgement.setOnCheckedChangeListener { _, checked -> remove.isEnabled = checked }
    addView(acknowledgement)
    addView(button(context, "Keep vault", ::cancelByUser, secondary = true))
    // The irreversible control stays last in both reading and focus order.
    addView(remove)
  }

  private fun root(
    context: Context,
    content: LinearLayout.() -> Unit,
  ): ScrollView {
    val layout = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      gravity = Gravity.CENTER_VERTICAL
      setPadding(dp(24), dp(24), dp(24), dp(24))
      setBackgroundColor(Color.rgb(20, 20, 22))
      content()
    }
    return ScrollView(context).apply {
      isFillViewport = true
      addView(
        layout,
        FrameLayout.LayoutParams(
          FrameLayout.LayoutParams.MATCH_PARENT,
          FrameLayout.LayoutParams.WRAP_CONTENT,
        ),
      )
      val title = layout.getChildAt(0)
      title.isFocusable = true
      post {
        title.sendAccessibilityEvent(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED)
        title.performAccessibilityAction(AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
      }
    }
  }

  private fun label(context: Context, text: String, size: Int): TextView = TextView(context).apply {
    this.text = text
    setTextColor(Color.WHITE)
    textSize = size.toFloat()
    importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_YES
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = dp(16) }
  }

  private fun button(
    context: Context,
    text: String,
    action: () -> Unit,
    secondary: Boolean = false,
    destructive: Boolean = false,
  ): Button = Button(context).apply {
    this.text = text
    minHeight = dp(48)
    val enabledBackground =
      if (secondary) CANCEL_BACKGROUND else if (destructive) DESTRUCTIVE_BACKGROUND else PRIMARY_BACKGROUND
    backgroundTintList = ColorStateList(
      arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
      intArrayOf(DISABLED_BACKGROUND, enabledBackground),
    )
    setTextColor(
      ColorStateList(
        arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
        intArrayOf(DISABLED_TEXT, Color.WHITE),
      ),
    )
    setOnClickListener { action() }
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = dp(12) }
  }

  private fun hardenedSecretInput(context: Context, privateKey: Boolean): EditText = EditText(context).apply {
    id = android.view.View.generateViewId()
    hint = if (privateKey) "Private key" else "Recovery phrase"
    setHintTextColor(Color.LTGRAY)
    setTextColor(Color.WHITE)
    minHeight = dp(56)
    isSaveEnabled = false
    freezesText = false
    importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
    setAutofillHints(null)
    val secretBase = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    inputType = if (privateKey) {
      secretBase or InputType.TYPE_TEXT_VARIATION_PASSWORD
    } else {
      secretBase or
        InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or
        InputType.TYPE_TEXT_FLAG_MULTI_LINE
    }
    imeOptions = EditorInfo.IME_ACTION_DONE or
      EditorInfo.IME_FLAG_NO_EXTRACT_UI or
      EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
    setPrivateImeOptions("nm")
    isLongClickable = false
    setTextIsSelectable(false)
    customSelectionActionModeCallback = object : android.view.ActionMode.Callback {
      override fun onCreateActionMode(mode: android.view.ActionMode?, menu: android.view.Menu?) = false
      override fun onPrepareActionMode(mode: android.view.ActionMode?, menu: android.view.Menu?) = false
      override fun onActionItemClicked(mode: android.view.ActionMode?, item: android.view.MenuItem?) = false
      override fun onDestroyActionMode(mode: android.view.ActionMode?) = Unit
    }
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = dp(16) }
  }

  private fun startCreateSeed() {
    val wordCount = (request as? AndroidSecretFlowRequest.CreateSeed)?.wordCount ?: return
    authenticateCreate("Authorize wallet creation") {
      when (val generated = AndroidVaultSecretOperations.generateMnemonic(wordCount)) {
        is AndroidVaultPlaintextResult.Failed -> reject(Failure.FAILED)
        is AndroidVaultPlaintextResult.Ready -> commitCreated(generated.plaintext, "seed", CANONICAL_PATH)
      }
    }
  }

  private fun startImportMnemonic() {
    val phrase = takeInputUtf8(normalizeMnemonic(input?.text?.toString().orEmpty()))
    if (phrase == null) {
      showInputError("That recovery phrase is invalid.")
      return
    }
    pendingSecretInput = phrase
    authenticateCreate("Authorize wallet import", importMnemonic@{
      val secretInput = pendingSecretInput ?: run {
        reject(Failure.INTERRUPTED)
        return@importMnemonic
      }
      pendingSecretInput = null
      when (val encoded = AndroidVaultSecretOperations.encodeMnemonic(secretInput)) {
        is AndroidVaultPlaintextResult.Failed -> {
          abandonInvalidCreate()
          showInputError("That recovery phrase is invalid.")
        }
        is AndroidVaultPlaintextResult.Ready -> {
          input?.text?.clear()
          commitCreated(encoded.plaintext, "seed", CANONICAL_PATH)
        }
      }
    })
  }

  private fun startImportPrivateKey() {
    val key = takePrivateKey(input?.text?.toString().orEmpty())
    if (key == null) {
      showInputError("That private key is invalid.")
      return
    }
    pendingSecretInput = key
    authenticateCreate("Authorize wallet import", importPrivateKey@{
      val secretInput = pendingSecretInput ?: run {
        reject(Failure.INTERRUPTED)
        return@importPrivateKey
      }
      pendingSecretInput = null
      when (val encoded = AndroidVaultSecretOperations.encodePrivateKey(secretInput)) {
        is AndroidVaultPlaintextResult.Failed -> {
          abandonInvalidCreate()
          showInputError("That private key is invalid.")
        }
        is AndroidVaultPlaintextResult.Ready -> {
          input?.text?.clear()
          commitCreated(encoded.plaintext, "private-key", null)
        }
      }
    })
  }

  private fun authenticateCreate(reason: String, afterAuthentication: () -> Unit) {
    when (val started = coordinator.beginCreate()) {
      is AndroidVaultCreateStart.Failed -> reject(mapFailure(started.reason))
      is AndroidVaultCreateStart.Authorize -> {
        createAuthorization = started.operation
        authenticate(
          reason,
          started.operation.cipher,
          onUserCancellation = {
            createAuthorization?.let(coordinator::cancel)
            createAuthorization = null
            pendingSecretInput?.let(::wipeNativeSecret)
            pendingSecretInput = null
            showAuthenticationCancelled()
          },
          completed = afterAuthentication,
        )
      }
    }
  }

  private fun commitCreated(plaintext: AndroidVaultPlaintext, accountType: String, path: String?) {
    val operation = createAuthorization ?: run {
      plaintext.close()
      reject(Failure.INTERRUPTED)
      return
    }
    val pathBuffer = directPublic(path.orEmpty())
    when (val committed = coordinator.finishCreateWithDerivedAddress(operation, plaintext, pathBuffer)) {
      is AndroidVaultCreateWithAddressResult.Failed -> reject(mapFailure(committed.reason))
      is AndroidVaultCreateWithAddressResult.Stored -> {
        val address = addressString(committed.address)
        resolve(
          mapOf(
            "outcome" to "created",
            "vaultId" to committed.vaultId,
            "accountType" to accountType,
            "address" to address,
            "derivationPath" to path,
          ),
        )
      }
    }
  }

  private fun startRevealMnemonic() {
    val vaultId = (request as? AndroidSecretFlowRequest.RevealMnemonic)?.vaultId ?: return
    authenticateOpen(vaultId, "Authorize recovery phrase access") { operation ->
      when (val result = coordinator.finishExportMnemonic(operation)) {
        is AndroidVaultOpenResult.Failed -> reject(mapFailure(result.reason))
        is AndroidVaultOpenResult.Opened -> showRecovery("Recovery phrase", result.value, false)
      }
    }
  }

  private fun startRevealPrivateKey() {
    val vaultId = (request as? AndroidSecretFlowRequest.RevealPrivateKey)?.vaultId ?: return
    authenticateOpen(vaultId, "Authorize private key access") { operation ->
      when (val result = coordinator.finishExportPrivateKey(operation)) {
        is AndroidVaultOpenResult.Failed -> reject(mapFailure(result.reason))
        is AndroidVaultOpenResult.Opened -> showRecovery("Private key", result.value, true)
      }
    }
  }

  private fun startBackupReveal() {
    val vaultId = (request as? AndroidSecretFlowRequest.VerifySeedBackup)?.vaultId ?: return
    if (!backupAcknowledged) return
    authenticateOpen(vaultId, "Authorize backup verification") { operation ->
      when (val result = coordinator.finishExportMnemonic(operation)) {
        is AndroidVaultOpenResult.Failed -> reject(mapFailure(result.reason))
        is AndroidVaultOpenResult.Opened -> showBackupPhrase(vaultId, result.value)
      }
    }
  }

  private fun startRecoverInterrupted() {
    val vaultId = (request as? AndroidSecretFlowRequest.RecoverInterrupted)?.vaultId ?: return
    authenticateOpen(vaultId, "Authorize wallet setup") { operation ->
      when (val result = coordinator.finishIdentifyAndDerive(operation)) {
        is AndroidVaultOpenResult.Failed -> reject(mapFailure(result.reason))
        is AndroidVaultOpenResult.Opened -> {
          val account = result.value
          resolve(
            mapOf(
              "outcome" to "created",
              "vaultId" to vaultId,
              "accountType" to account.accountType,
              "address" to addressString(account.address),
              "derivationPath" to account.derivationPath,
            ),
          )
        }
      }
    }
  }

  private fun startDeleteVault() {
    val vaultId = (request as? AndroidSecretFlowRequest.DeleteVault)?.vaultId ?: return
    authenticateDeviceOwner("Authorize vault deletion") {
      if (settled.get()) return@authenticateDeviceOwner
      // This phase cannot delete anything. The module retains only the exact, one-use public
      // authorization; JavaScript must durably record intent and reconcile a deleting snapshot
      // before deleteAuthorizedVaultAsync can invoke the coordinator.
      onDeleteAuthorized(vaultId)
      resolve(mapOf("outcome" to "authorized"))
    }
  }

  private fun authenticateOpen(
    vaultId: String,
    reason: String,
    onAuthenticationError: (() -> Unit)? = null,
    afterAuthentication: (AndroidVaultOpenAuthorization) -> Unit,
  ) {
    when (val started = coordinator.beginOpen(vaultId)) {
      is AndroidVaultOpenStart.Failed -> reject(mapFailure(started.reason))
      is AndroidVaultOpenStart.Authorize -> {
        openAuthorization = started.operation
        authenticate(
          reason,
          started.operation.cipher,
          onAuthenticationError,
          onUserCancellation = {
            openAuthorization?.let(coordinator::cancel)
            openAuthorization = null
            onAuthenticationError?.invoke() ?: showAuthenticationCancelled()
          },
        ) {
          afterAuthentication(started.operation)
        }
      }
    }
  }

  private fun authenticate(
    reason: String,
    cipher: javax.crypto.Cipher,
    onAuthenticationError: (() -> Unit)? = null,
    onUserCancellation: (() -> Unit)? = null,
    completed: () -> Unit,
  ) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription(reason)
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
    biometricPrompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometricPrompt = null
          if (!settled.get() && result.cryptoObject?.cipher === cipher) {
            completed()
          } else if (!settled.get()) {
            reject(Failure.AUTHENTICATION)
          }
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometricPrompt = null
          if (settled.get()) return
          if (
            errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
            errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
          ) {
            onUserCancellation?.invoke() ?: onAuthenticationError?.invoke()
            ?: reject(Failure.AUTHENTICATION)
          } else {
            onAuthenticationError?.invoke() ?: reject(Failure.AUTHENTICATION)
          }
        }
      },
    ).also { it.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
  }

  /** A deletion does not decrypt material, so it uses a new device-owner prompt without a Cipher. */
  private fun authenticateDeviceOwner(reason: String, completed: () -> Unit) {
    val info = BiometricPrompt.PromptInfo.Builder()
      .setTitle("Wren")
      .setDescription(reason)
      .setAllowedAuthenticators(
        BiometricManager.Authenticators.BIOMETRIC_STRONG or
          BiometricManager.Authenticators.DEVICE_CREDENTIAL,
      )
      .build()
    biometricPrompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity),
      object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
          biometricPrompt = null
          if (!settled.get()) completed()
        }

        override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
          biometricPrompt = null
          if (settled.get()) return
          if (
            errorCode == BiometricPrompt.ERROR_USER_CANCELED ||
            errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON
          ) {
            resolve(mapOf("outcome" to "cancelled"))
          } else {
            reject(Failure.AUTHENTICATION)
          }
        }
      },
    ).also { it.authenticate(info) }
  }

  private fun showRecovery(title: String, secret: AndroidNativeSecret, privateKey: Boolean) {
    val value = secret.consume { bytes ->
      if (privateKey) "0x${bytesToHex(bytes)}" else bytesToUtf8(bytes)
    }
    // Android text rendering necessarily retains implementation-managed character copies while
    // visible. We clear the widget on every exit; clipboard and share affordances are absent.
    val view = root(activity) {
      addView(label(activity, title, 26))
      addView(label(activity, "Keep this private. Anyone who sees it can access your wallet.", 17))
      addView(label(activity, recoveryTimeoutCopy(), 16))
      val visibleRecovery = label(activity, value, 18).also {
        it.setTextIsSelectable(false)
        it.isLongClickable = false
        if (privateKey) it.typeface = Typeface.MONOSPACE
      }
      recoveryText = visibleRecovery
      addView(visibleRecovery)
      addView(button(activity, "Done", action = { resolve(mapOf("outcome" to "completed")) }))
    }
    dialogView(view)
    if (fragment?.view != null) scheduleRecoveryTimeout()
  }

  private fun showBackupPhrase(vaultId: String, secret: AndroidNativeSecret) {
    val phrase = secret.consume(::bytesToUtf8)
    val wordCount = phrase.trim().split(Regex("\\s+")).size
    val positions = sampleBackupPositions(wordCount) ?: run {
      reject(Failure.FAILED)
      return
    }
    backupVaultId = vaultId
    sampledWordPositions = positions
    val view = root(activity) {
      addView(label(activity, "Back up your recovery phrase", 26))
      addView(label(
        activity,
        "Write these words down in order and store them somewhere private and secure. Do not copy or share them.",
        17,
      ))
      addView(label(activity, recoveryTimeoutCopy(), 16))
      recoveryText = label(activity, phrase, 18).also {
        it.setTextIsSelectable(false)
        it.isLongClickable = false
      }
      addView(recoveryText!!)
      addView(button(activity, "I've written it down", ::showBackupVerification))
      addView(button(activity, "Cancel", ::cancelByUser, secondary = true))
    }
    dialogView(view)
    if (fragment?.view != null) scheduleRecoveryTimeout()
  }

  private fun showBackupVerification() {
    val positions = sampledWordPositions ?: return reject(Failure.INTERRUPTED)
    cancelRecoveryTimeout()
    recoveryText?.text = ""
    recoveryText = null
    verificationInputs = emptyList()
    val view = root(activity) {
      addView(label(activity, "Verify backup", 26))
      addView(label(
        activity,
        "The phrase is now hidden. Enter the requested words from your written copy.",
        17,
      ))
      val fields = positions.map { position ->
        val field = hardenedSecretInput(activity, privateKey = false).apply {
          hint = ""
          inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        }
        addView(label(activity, "Word ${position + 1}", 16).apply { labelFor = field.id })
        addView(field)
        field
      }
      verificationInputs = fields
      val submit = button(activity, "Verify backup", ::startBackupComparison).apply { isEnabled = false }
      fields.forEach { field ->
        field.addTextChangedListener(object : TextWatcher {
          override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
          override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
          override fun afterTextChanged(s: Editable?) {
            submit.isEnabled = fields.all { it.text?.isNotEmpty() == true }
          }
        })
      }
      addView(submit)
      addView(button(activity, "Cancel", ::cancelByUser, secondary = true))
    }
    dialogView(view)
  }

  private fun startBackupComparison() {
    val vaultId = backupVaultId ?: return reject(Failure.INTERRUPTED)
    val positions = sampledWordPositions ?: return reject(Failure.INTERRUPTED)
    if (verificationInputs.size != positions.size || verificationInputs.any { it.text.isNullOrEmpty() }) return
    authenticateOpen(
      vaultId,
      "Authorize backup verification",
      onAuthenticationError = {
        openAuthorization?.let(coordinator::cancel)
        openAuthorization = null
        showVerificationAuthenticationError()
      },
    ) { operation ->
      when (val result = coordinator.finishExportMnemonic(operation)) {
        is AndroidVaultOpenResult.Failed -> {
          // Keep fields intact for a transient authentication error.
          openAuthorization = null
          result.reason.let { showVerificationAuthenticationError() }
        }
        is AndroidVaultOpenResult.Opened -> compareBackupWords(result.value, positions)
      }
    }
  }

  private fun compareBackupWords(secret: AndroidNativeSecret, positions: IntArray) {
    val wrong = secret.consume { phrase -> compareSampledWords(phrase, positions, verificationInputs) }
    if (wrong.isEmpty()) {
      if (!backupMarkers.markVerified(backupVaultId ?: return reject(Failure.INTERRUPTED))) {
        reject(Failure.FAILED)
      } else {
        resolve(mapOf("outcome" to "completed"))
      }
      return
    }
    verificationFailures += 1
    wrong.forEach { index -> verificationInputs[index].error = "Word does not match." }
    verificationInputs[wrong.first()].requestFocus()
    if (verificationFailures >= MAX_BACKUP_COMPARISON_FAILURES) {
      showBackupVerificationFailure()
    }
  }

  private fun showVerificationAuthenticationError() {
    verificationInputs.firstOrNull()?.error =
      "Authentication was cancelled or did not complete. Try again."
    verificationInputs.firstOrNull()?.requestFocus()
  }

  private fun showAuthenticationCancelled() {
    val message = "Authentication was cancelled. You can try again."
    input?.let {
      it.error = message
      it.requestFocus()
    } ?: fragment?.view?.announceForAccessibility(message)
  }

  private fun showBackupVerificationFailure() {
    verificationInputs.forEach { it.text?.clear() }
    verificationInputs = emptyList()
    sampledWordPositions?.fill(-1)
    sampledWordPositions = null
    backupVaultId = null
    dialogView(root(activity) {
      addView(label(activity, "Backup could not be verified", 26))
      addView(label(activity, "Your wallet is unchanged.", 17))
      addView(button(activity, "Dismiss", { reject(Failure.FAILED) }))
    })
  }

  private fun dialogView(view: android.view.View) {
    fragment?.replaceContent(view)
  }

  private fun takeInputUtf8(value: String): ByteBuffer? {
    val encoded = value.toByteArray(StandardCharsets.UTF_8)
    if (value.isEmpty() || encoded.size > 256) {
      encoded.fill(0)
      return null
    }
    return ByteBuffer.allocateDirect(encoded.size).apply {
      put(encoded)
      flip()
      encoded.fill(0)
    }
  }

  private fun takePrivateKey(value: String): ByteBuffer? {
    val normalized = value.filterNot(Char::isWhitespace).removePrefix("0x").removePrefix("0X")
    if (normalized.length != 64 || normalized.any { it.digitToIntOrNull(16) == null }) return null
    return ByteBuffer.allocateDirect(32).apply {
      for (index in 0 until 32) {
        put(((normalized[index * 2].digitToInt(16) shl 4) or normalized[index * 2 + 1].digitToInt(16)).toByte())
      }
      flip()
    }
  }

  private fun normalizeMnemonic(value: String): String = value.trim().split(Regex("\\s+")).joinToString(" ")

  private fun showInputError(message: String) {
    input?.error = message
    input?.requestFocus()
  }

  private fun abandonInvalidCreate() {
    createAuthorization?.let(coordinator::cancel)
    createAuthorization = null
  }

  private fun resolve(value: Map<String, Any?>) {
    if (!settled.compareAndSet(false, true)) return
    clearUiSecrets()
    AndroidSecretFlowRegistry.remove(sessionId)
    fragment?.closeFromController()
    onSettled()
    promise.resolve(value)
  }

  private fun reject(failure: Failure) {
    if (!settled.compareAndSet(false, true)) return
    clearUiSecrets()
    createAuthorization?.let(coordinator::cancel)
    openAuthorization?.let(coordinator::cancel)
    AndroidSecretFlowRegistry.remove(sessionId)
    fragment?.closeFromController()
    onSettled()
    promise.reject(failure.code, failure.message, null)
  }

  private fun interrupt(failure: Failure) = reject(failure)

  private fun clearUiSecrets() {
    cancelRecoveryTimeout()
    unregisterCaptureProtection()
    biometricPrompt?.cancelAuthentication()
    biometricPrompt = null
    pendingSecretInput?.let(::wipeNativeSecret)
    pendingSecretInput = null
    input?.text?.clear()
    input = null
    recoveryText?.text = ""
    recoveryText = null
    verificationInputs.forEach { it.text?.clear() }
    verificationInputs = emptyList()
    sampledWordPositions?.fill(-1)
    sampledWordPositions = null
    backupVaultId = null
    backupAcknowledged = false
    verificationFailures = 0
  }

  /** Compares UTF-8 word spans without materializing the vault-derived phrase as a String. */
  private fun compareSampledWords(
    phrase: ByteBuffer,
    positions: IntArray,
    fields: List<EditText>,
  ): List<Int> {
    val spans = mutableListOf<IntRange>()
    val source = phrase.duplicate()
    var wordStart = -1
    var index = 0
    while (source.hasRemaining()) {
      val value = source.get().toInt() and 0xff
      if (value == SPACE_BYTE) {
        if (wordStart >= 0) {
          spans += wordStart until index
          wordStart = -1
        }
      } else if (wordStart < 0) {
        wordStart = index
      }
      index += 1
    }
    if (wordStart >= 0) spans += wordStart until index
    val wrong = mutableListOf<Int>()
    positions.forEachIndexed { fieldIndex, wordPosition ->
      val expected = spans.getOrNull(wordPosition)
      val actual = fields[fieldIndex].text.toString()
        .trim()
        .lowercase(Locale.ROOT)
        .toByteArray(StandardCharsets.UTF_8)
      val matches = expected != null && expected.last < phrase.limit() && actual.size == expected.count() &&
        actual.indices.all { offset -> phrase.get(expected.first + offset) == actual[offset] }
      actual.fill(0)
      if (!matches) wrong += fieldIndex
    }
    return wrong
  }

  private fun sampleBackupPositions(wordCount: Int): IntArray? = when (wordCount) {
    12 -> IntArray(12) { it }
    24 -> {
      val picked = sortedSetOf<Int>()
      while (picked.size < 6) picked += secureRandom.nextInt(24)
      picked.toIntArray()
    }
    else -> null
  }

  /** Recovery is intentionally the only screen with a timer; setup metadata remains untimed. */
  private fun scheduleRecoveryTimeout() {
    cancelRecoveryTimeout()
    val duration = recoveryTimeoutMillis()
    val warning = Runnable {
      recoveryWarning = null
      if (!settled.get() && recoveryText != null) {
        recoveryText?.announceForAccessibility("This screen will close in 30 seconds.")
      }
    }
    val timeout = Runnable {
      recoveryTimeout = null
      if (!settled.get() && recoveryText != null) {
        recoveryText?.announceForAccessibility("For your security, this screen is closing.")
        val close = Runnable {
          recoveryTimeout = null
          if (!settled.get() && recoveryText != null) reject(Failure.INTERRUPTED)
        }
        recoveryTimeout = close
        mainHandler.postDelayed(close, ACCESSIBILITY_ANNOUNCEMENT_MILLIS)
      }
    }
    recoveryWarning = warning
    recoveryTimeout = timeout
    mainHandler.postDelayed(warning, duration - RECOVERY_WARNING_LEAD_MILLIS)
    mainHandler.postDelayed(timeout, duration)
  }

  private fun cancelRecoveryTimeout() {
    recoveryWarning?.let(mainHandler::removeCallbacks)
    recoveryWarning = null
    recoveryTimeout?.let(mainHandler::removeCallbacks)
    recoveryTimeout = null
  }

  private fun recoveryTimeoutMillis(): Long {
    val accessibility =
      activity.getSystemService(android.view.accessibility.AccessibilityManager::class.java)
    return if (accessibility?.isTouchExplorationEnabled == true) {
      ACCESSIBLE_RECOVERY_TIMEOUT_MILLIS
    } else {
      RECOVERY_TIMEOUT_MILLIS
    }
  }

  private fun recoveryTimeoutCopy(): String =
    "This screen closes automatically after ${recoveryTimeoutMillis() / 1_000} seconds."

  private fun mapFailure(failure: AndroidVaultCoordinatorFailure): Failure = when (failure) {
    is AndroidVaultCoordinatorFailure.Busy -> Failure.BUSY
    is AndroidVaultCoordinatorFailure.Cancelled -> Failure.INTERRUPTED
    is AndroidVaultCoordinatorFailure.Crypto -> when (failure.reason) {
      VaultCryptoFailure.DEVICE_NOT_SECURE -> Failure.DEVICE_LOCK_REQUIRED
      VaultCryptoFailure.AUTHENTICATION_REQUIRED,
      VaultCryptoFailure.AUTHENTICATION_FAILED,
      VaultCryptoFailure.KEY_INVALIDATED -> Failure.AUTHENTICATION
      else -> Failure.FAILED
    }
    else -> Failure.FAILED
  }

  private fun dp(value: Int): Int = (value * activity.resources.displayMetrics.density).toInt()

  /**
   * FLAG_SECURE blocks ordinary screenshots and most screen casting. Android only exposes an
   * explicit screen-capture callback on API 34+, so older supported devices retain FLAG_SECURE as
   * best-effort capture protection and still cancel on lifecycle interruption.
   */
  private fun registerCaptureProtection() {
    if (Build.VERSION.SDK_INT < 34) return
    stopCaptureProtection = AndroidScreenCaptureApi34.register(activity) {
      interrupt(Failure.CAPTURED)
    }
  }

  private fun unregisterCaptureProtection() {
    if (Build.VERSION.SDK_INT < 34) return
    stopCaptureProtection?.invoke()
    stopCaptureProtection = null
  }

  private enum class Failure(val code: String, val message: String) {
    BUSY("E_SECRET_FLOW_BUSY", "A secure wallet operation is already in progress."),
    DEVICE_LOCK_REQUIRED("E_SECRET_FLOW_DEVICE_LOCK_REQUIRED", "Set a device lock to protect this wallet."),
    AUTHENTICATION("E_SECRET_FLOW_AUTHENTICATION", "Authentication did not complete."),
    CAPTURED("E_SECRET_FLOW_CAPTURED", "For your security, this operation was cancelled."),
    INTERRUPTED("E_SECRET_FLOW_INTERRUPTED", "For your security, this operation was cancelled."),
    FAILED("E_SECRET_FLOW_FAILED", "The secure wallet operation could not be completed."),
  }

  private companion object {
    const val CANONICAL_PATH = "m/44'/60'/0'/0/0"
    const val RECOVERY_TIMEOUT_MILLIS = 60_000L
    const val ACCESSIBLE_RECOVERY_TIMEOUT_MILLIS = 120_000L
    const val RECOVERY_WARNING_LEAD_MILLIS = 30_000L
    const val ACCESSIBILITY_ANNOUNCEMENT_MILLIS = 1_000L
    const val MAX_BACKUP_COMPARISON_FAILURES = 3
    const val SPACE_BYTE = 0x20
    val PRIMARY_BACKGROUND: Int = Color.rgb(54, 85, 184)
    val CANCEL_BACKGROUND: Int = Color.rgb(65, 65, 70)
    val DESTRUCTIVE_BACKGROUND: Int = Color.rgb(165, 42, 42)
    val DISABLED_BACKGROUND: Int = Color.rgb(45, 45, 48)
    val DISABLED_TEXT: Int = Color.rgb(150, 150, 155)
    val secureRandom = SecureRandom()
  }
}

internal object AndroidSecretFlowRegistry {
  private val flows = ConcurrentHashMap<String, AndroidSecretFlowController>()

  fun register(controller: AndroidSecretFlowController) {
    check(flows.putIfAbsent(controller.sessionId, controller) == null) { "secret flow session collision" }
  }

  fun find(sessionId: String): AndroidSecretFlowController? = flows[sessionId]

  fun remove(sessionId: String) {
    flows.remove(sessionId)
  }
}

private fun isDeviceSecure(context: Context): Boolean =
  context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true

private fun directPublic(value: String): ByteBuffer = ByteBuffer.allocateDirect(value.length).apply {
  put(value.toByteArray(StandardCharsets.UTF_8))
  flip()
}

private fun addressString(address: ByteBuffer): String = "0x${bytesToHex(address)}"

private fun bytesToUtf8(bytes: ByteBuffer): String {
  val copy = ByteArray(bytes.remaining())
  bytes.duplicate().get(copy)
  return String(copy, StandardCharsets.UTF_8).also { copy.fill(0) }
}

private fun bytesToHex(bytes: ByteBuffer): String {
  val alphabet = "0123456789abcdef"
  val source = bytes.duplicate()
  return buildString(source.remaining() * 2) {
    while (source.hasRemaining()) {
      val value = source.get().toInt() and 0xff
      append(alphabet[value ushr 4])
      append(alphabet[value and 0x0f])
    }
  }
}

@RequiresApi(34)
private object AndroidScreenCaptureApi34 {
  fun register(activity: FragmentActivity, captured: () -> Unit): () -> Unit {
    val callback = android.app.Activity.ScreenCaptureCallback(captured)
    activity.registerScreenCaptureCallback(ContextCompat.getMainExecutor(activity), callback)
    return { activity.unregisterScreenCaptureCallback(callback) }
  }
}
