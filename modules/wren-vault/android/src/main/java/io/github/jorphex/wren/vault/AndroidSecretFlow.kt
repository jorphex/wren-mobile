package io.github.jorphex.wren.vault

import android.app.KeyguardManager
import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.ContentResolver
import android.content.Intent
import android.net.Uri
import android.content.res.ColorStateList
import android.graphics.text.LineBreaker
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.provider.Settings
import android.text.Spannable
import android.text.SpannableString
import android.text.Layout
import android.text.InputType
import android.text.Editable
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.TypefaceSpan
import android.util.Log
import android.view.Gravity
import android.view.ActionMode
import android.view.KeyEvent
import android.view.Menu
import android.view.MenuItem
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inputmethod.EditorInfo
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.biometric.BiometricPrompt
import androidx.biometric.BiometricManager
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.fragment.app.DialogFragment
import androidx.fragment.app.FragmentActivity
import expo.modules.kotlin.Promise
import java.nio.ByteBuffer
import java.nio.CharBuffer
import java.nio.charset.CodingErrorAction
import java.nio.charset.StandardCharsets
import android.os.ParcelFileDescriptor
import java.util.UUID
import java.util.Locale
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean

private const val WREN_STATE_MOTION_MILLIS = 120L

/**
 * A private key is rendered in a visible multiline surface. Reserving the conservative number
 * of lines keeps Show and Hide from moving the controls below it, while the enclosing screen can
 * still scroll vertically for accessibility text sizes that need more room.
 */
internal data class AndroidPrivateKeyDisplayGeometry(
  val minimumLines: Int,
)

internal fun privateKeyDisplayGeometry(
  viewportWidthDp: Int,
  fontScale: Float,
): AndroidPrivateKeyDisplayGeometry {
  require(viewportWidthDp > 0)
  require(fontScale > 0f)
  // The root has 16dp side padding and the key panel has 14dp side padding. `0x` plus 32 bytes
  // of hex is 66 monospace glyphs; use a conservative width so the concealed surface reserves
  // at least the revealed key's height.
  val contentWidthDp = (viewportWidthDp - 60).coerceAtLeast(1)
  val charactersPerLine = kotlin.math.floor(contentWidthDp / (0.61f * 16f * fontScale))
    .toInt()
    .coerceAtLeast(1)
  return AndroidPrivateKeyDisplayGeometry(
    minimumLines = kotlin.math.ceil(66f / charactersPerLine).toInt().coerceAtLeast(2),
  )
}

/** The stable two-action row must keep its short labels on one line at large text. */
internal data class AndroidPrivateKeyActionGeometry(
  val actionWidthDp: Int,
  val labelWidthDp: Int,
  val labelFits: Boolean,
)

internal fun privateKeyActionGeometry(
  viewportWidthDp: Int,
  fontScale: Float,
): AndroidPrivateKeyActionGeometry {
  require(viewportWidthDp > 0)
  require(fontScale > 0f)
  // The root has 20dp side insets and the actions have an 8dp combined gutter. `Copy` is the
  // widest visible label; this conservative UI-font estimate includes the button's 16dp sides.
  val actionWidthDp = maxOf(0, (viewportWidthDp - 40 - 8) / 2)
  val labelWidthDp = kotlin.math.ceil(4f * 0.64f * 15f * fontScale + 32f).toInt()
  return AndroidPrivateKeyActionGeometry(
    actionWidthDp = actionWidthDp,
    labelWidthDp = labelWidthDp,
    labelFits = labelWidthDp <= actionWidthDp,
  )
}

/** Keeps full 12-word verification compact without squeezing large text or narrow screens. */
internal fun backupVerificationColumns(screenWidthDp: Int, fontScale: Float): Int {
  require(screenWidthDp > 0)
  require(fontScale > 0f)
  return if (screenWidthDp >= 360 && fontScale < 1.3f) 2 else 1
}

/**
 * Secret entry keeps normal Android long-press Paste, but never exposes a secret to copy, cut,
 * or share. Every paste path is owned here so a clipboard value is bounded before it can become
 * widget state; the native flow never needs a prominent clipboard button.
 */
internal class AndroidSecretEditText(
  context: Context,
  private val maxPasteUtf8Bytes: Int,
  private val allowPaste: Boolean = true,
) : EditText(context) {
  private fun handleSecretAction(mode: ActionMode?, item: MenuItem?): Boolean = when (item?.itemId) {
    android.R.id.paste,
    android.R.id.pasteAsPlainText -> {
      val handled = if (allowPaste) pasteFromSystemClipboard() else true
      mode?.finish()
      handled
    }
    android.R.id.copy,
    android.R.id.cut,
    android.R.id.shareText -> true
    else -> false
  }

  private val secretActionModeCallback = object : ActionMode.Callback {
    override fun onCreateActionMode(mode: ActionMode?, menu: Menu?): Boolean {
      removeUnsafeActions(menu)
      ensurePasteAction(menu)
      return menu?.size()?.let { it > 0 } == true
    }

    override fun onPrepareActionMode(mode: ActionMode?, menu: Menu?): Boolean {
      removeUnsafeActions(menu)
      ensurePasteAction(menu)
      return true
    }

    override fun onActionItemClicked(mode: ActionMode?, item: MenuItem?): Boolean =
      handleSecretAction(mode, item)

    override fun onDestroyActionMode(mode: ActionMode?) = Unit
  }

  init {
    // Android does not reliably populate an empty password field's insertion toolbar. Supply the
    // normal Paste item ourselves while retaining the framework toolbar and bounding the actual
    // clipboard read below. Selection still cannot expose outbound secret actions.
    isLongClickable = true
    customSelectionActionModeCallback = secretActionModeCallback
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      customInsertionActionModeCallback = secretActionModeCallback
    }
  }

  override fun onTextContextMenuItem(id: Int): Boolean = when (id) {
    android.R.id.paste,
    android.R.id.pasteAsPlainText -> if (allowPaste) pasteFromSystemClipboard() else true
    android.R.id.copy,
    android.R.id.cut,
    android.R.id.shareText -> false
    else -> super.onTextContextMenuItem(id)
  }

  override fun onKeyShortcut(keyCode: Int, event: KeyEvent?): Boolean = when {
    isPasteShortcut(keyCode, event) -> if (allowPaste) pasteFromSystemClipboard() else true
    isBlockedShortcut(keyCode, event) -> true
    else -> super.onKeyShortcut(keyCode, event)
  }

  override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean = when {
    isPasteShortcut(keyCode, event) -> if (allowPaste) pasteFromSystemClipboard() else true
    isBlockedShortcut(keyCode, event) -> true
    else -> super.onKeyDown(keyCode, event)
  }

  override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean = when (action) {
    AccessibilityNodeInfo.ACTION_PASTE -> if (allowPaste) pasteFromSystemClipboard() else true
    AccessibilityNodeInfo.ACTION_COPY,
    AccessibilityNodeInfo.ACTION_CUT -> false
    else -> super.performAccessibilityAction(action, arguments)
  }

  override fun performLongClick(): Boolean {
    if (allowPaste && text.isNullOrEmpty() && clipboardHasPrimaryClip()) {
      requestFocus()
      setSelection(0)
      if (startActionMode(secretActionModeCallback, ActionMode.TYPE_FLOATING) != null) {
        return true
      }
    }
    return super.performLongClick()
  }

  private fun pasteFromSystemClipboard(): Boolean {
    val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return true
    val pasted = runCatching { clipboard.primaryClip }.getOrNull()
      ?.takeIf { it.itemCount == 1 }
      ?.getItemAt(0)
      ?.text
      ?.toString()
      ?.takeIf { it.isNotEmpty() }
      ?: run {
        announcePasteRejection("Clipboard has no plain text for this secure field.")
        return true
      }
    if (!isWithinPasteLimit(pasted)) {
      announcePasteRejection("Clipboard text is too long for this secure field.")
      return true
    }
    val editable = text ?: return false
    val start = selectionStart.coerceIn(0, editable.length)
    val end = selectionEnd.coerceIn(0, editable.length)
    val lower = minOf(start, end)
    editable.replace(lower, maxOf(start, end), pasted)
    setSelection((lower + pasted.length).coerceIn(0, editable.length))
    return true
  }

  private fun isWithinPasteLimit(value: String): Boolean {
    val bytes = value.toByteArray(StandardCharsets.UTF_8)
    return try {
      bytes.size <= maxPasteUtf8Bytes
    } finally {
      bytes.fill(0)
    }
  }

  private fun announcePasteRejection(message: String) {
    Toast.makeText(context, message, Toast.LENGTH_SHORT).show()
    announceForAccessibility(message)
  }

  private fun removeUnsafeActions(menu: Menu?) {
    menu?.removeItem(android.R.id.copy)
    menu?.removeItem(android.R.id.cut)
    menu?.removeItem(android.R.id.shareText)
    if (!allowPaste) {
      menu?.removeItem(android.R.id.paste)
      menu?.removeItem(android.R.id.pasteAsPlainText)
    }
    // Process Text actions have app-defined ids. Hide their outbound Intent rather than rely
    // on a framework resource that is absent from some Android API stubs.
    menu?.let { actions ->
      for (index in actions.size() - 1 downTo 0) {
        if (actions.getItem(index).intent?.action == Intent.ACTION_PROCESS_TEXT) {
          actions.removeItem(actions.getItem(index).itemId)
        }
      }
    }
  }

  private fun ensurePasteAction(menu: Menu?) {
    if (!allowPaste || menu == null || menu.findItem(android.R.id.paste) != null) return
    if (!clipboardHasPrimaryClip()) return
    menu.add(Menu.NONE, android.R.id.paste, Menu.NONE, android.R.string.paste)
      .setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS)
  }

  private fun clipboardHasPrimaryClip(): Boolean =
    context.getSystemService(ClipboardManager::class.java)?.hasPrimaryClip() == true

  private fun isPasteShortcut(keyCode: Int, event: KeyEvent?): Boolean =
    event != null && (
      event.isCtrlPressed && keyCode == KeyEvent.KEYCODE_V ||
        keyCode == KeyEvent.KEYCODE_INSERT && event.isShiftPressed
      )

  private fun isBlockedShortcut(keyCode: Int, event: KeyEvent?): Boolean =
    event != null && event.isCtrlPressed && keyCode in setOf(
      KeyEvent.KEYCODE_C,
      KeyEvent.KEYCODE_X,
    )
}

/**
 * Clipboard ownership outlives a dismissed secret dialog. Android may hide clipboard metadata
 * after focus loss, so an unverifiable clear retains ownership and retries when Wren foregrounds.
 * A newer, differently labelled clip is never disturbed.
 */
internal object AndroidPrivateKeyClipboardOwner {
  private const val RETRY_MILLIS = 5_000L
  private val handler = Handler(Looper.getMainLooper())
  private var context: Context? = null
  private var label: String? = null
  private var contentDigest: ByteArray? = null
  private var clearRunnable: Runnable? = null
  private var listening = false
  private var ownershipUncertain = false
  private val listener = ClipboardManager.OnPrimaryClipChangedListener { inspectReplacement() }

  @Synchronized
  fun claim(context: Context, label: String, clip: ClipData, timeoutMillis: Long): Boolean {
    relinquish()
    val claimedText = clip.takeIf { it.itemCount == 1 }?.getItemAt(0)?.text ?: return false
    val claimedDigest = digest(claimedText)
    val appContext = context.applicationContext
    val clipboard = appContext.getSystemService(ClipboardManager::class.java) ?: run {
      claimedDigest.fill(0)
      return false
    }
    this.context = appContext
    this.label = label
    this.contentDigest = claimedDigest
    if (!listening) {
      clipboard.addPrimaryClipChangedListener(listener)
      listening = true
    }
    return try {
      clipboard.setPrimaryClip(clip)
      inspectReplacement()
      schedule(timeoutMillis)
      true
    } catch (_: RuntimeException) {
      relinquish()
      false
    }
  }

  @Synchronized
  fun requestClear(expectedLabel: String?) {
    if (expectedLabel == null || expectedLabel != label) return
    clearIfOwned()
  }

  @Synchronized
  fun retryClear() {
    if (label != null) clearIfOwned()
  }

  /** Clears while user-leave still permits an exact label and digest ownership check. */
  @Synchronized
  fun clearBeforeUserLeaves() {
    if (label != null) clearIfOwned()
  }

  /** Never trade a newer user clip for an unverifiable clear after focus loss. */
  @Synchronized
  fun clearAtBackground() {
    if (label != null) clearIfOwned()
  }

  @Synchronized
  private fun inspectReplacement() {
    val owned = label ?: return
    val digest = contentDigest ?: return relinquish()
    val clipboard = context?.getSystemService(ClipboardManager::class.java) ?: return
    val current = readIdentity(clipboard)
    if (current == null) {
      ownershipUncertain = true
      return
    }
    ownershipUncertain = false
    if (current.first != owned || !MessageDigest.isEqual(current.second, digest)) relinquish()
  }

  private fun clearIfOwned() {
    val owned = label ?: return
    val digest = contentDigest ?: return relinquish()
    val clipboard = context?.getSystemService(ClipboardManager::class.java) ?: run {
      schedule(RETRY_MILLIS)
      return
    }
    val current = readIdentity(clipboard)
    if (current == null) {
      ownershipUncertain = true
      schedule(RETRY_MILLIS)
      return
    }
    ownershipUncertain = false
    if (current.first != owned || !MessageDigest.isEqual(current.second, digest)) {
      relinquish()
      return
    }
    try {
      clearClipboard(clipboard)
      relinquish()
    } catch (_: RuntimeException) {
      schedule(RETRY_MILLIS)
    }
  }

  private fun schedule(delayMillis: Long) {
    clearRunnable?.let(handler::removeCallbacks)
    val retry = Runnable { retryClear() }
    clearRunnable = retry
    handler.postDelayed(retry, delayMillis)
  }

  private fun relinquish() {
    clearRunnable?.let(handler::removeCallbacks)
    clearRunnable = null
    val clipboard = context?.getSystemService(ClipboardManager::class.java)
    if (listening) runCatching { clipboard?.removePrimaryClipChangedListener(listener) }
    listening = false
    label = null
    contentDigest?.fill(0)
    contentDigest = null
    ownershipUncertain = false
    context = null
  }

  private fun readIdentity(clipboard: ClipboardManager): Pair<String, ByteArray>? = runCatching {
    val description = clipboard.primaryClipDescription ?: return@runCatching null
    val clip = clipboard.primaryClip?.takeIf { it.itemCount == 1 } ?: return@runCatching null
    val text = clip.getItemAt(0).text ?: return@runCatching null
    description.label?.toString()?.let { it to digest(text) }
  }.getOrNull()

  private fun clearClipboard(clipboard: ClipboardManager) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      clipboard.clearPrimaryClip()
    } else {
      clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
    }
  }

  private fun digest(value: CharSequence): ByteArray {
    val bytes = value.toString().toByteArray(StandardCharsets.UTF_8)
    return try {
      MessageDigest.getInstance("SHA-256").digest(bytes)
    } finally {
      bytes.fill(0)
    }
  }
}

/**
 * A generated key stays in one wipe-on-close direct buffer until native backup
 * verification succeeds. It never becomes JavaScript data or persistent state.
 */
internal class AndroidGeneratedPrivateKey internal constructor(
  private val bytes: ByteBuffer,
) : AutoCloseable {
  private var closed = false

  fun displayHex(): String {
    check(!closed) { "generated private key is already closed" }
    val view = bytes.duplicate().apply { clear() }
    return buildString(2 + PRIVATE_KEY_LENGTH * 2) {
      append("0x")
      while (view.hasRemaining()) {
        val value = view.get().toInt() and 0xff
        append(HEX[value ushr 4])
        append(HEX[value and 0x0f])
      }
    }
  }

  fun matches(candidate: ByteBuffer): Boolean {
    check(!closed) { "generated private key is already closed" }
    if (!candidate.isDirect || candidate.capacity() != PRIVATE_KEY_LENGTH) return false
    val expected = bytes.duplicate().apply { clear() }
    val actual = candidate.duplicate().apply { clear() }
    var difference = 0
    while (expected.hasRemaining()) {
      difference = difference or (expected.get().toInt() xor actual.get().toInt())
    }
    return difference == 0
  }

  /** Derives public account evidence from a separately consumed copy; the pending key stays live. */
  fun deriveAddress(): AndroidVaultPublicBytesResult {
    check(!closed) { "generated private key is already closed" }
    val copy = ByteBuffer.allocateDirect(PRIVATE_KEY_LENGTH).apply {
      put(bytes.duplicate().apply { clear() })
      flip()
    }
    return when (val encoded = AndroidVaultSecretOperations.encodePrivateKey(copy)) {
      is AndroidVaultPlaintextResult.Failed -> AndroidVaultPublicBytesResult.Failed(encoded.reason)
      is AndroidVaultPlaintextResult.Ready -> encoded.plaintext.consume { plaintext ->
        AndroidVaultSecretOperations.deriveEvmAddress(plaintext, ByteBuffer.allocateDirect(0))
      }
    }
  }

  fun encode(): AndroidVaultPlaintextResult {
    check(!closed) { "generated private key is already closed" }
    closed = true
    return AndroidVaultSecretOperations.encodePrivateKey(bytes)
  }

  override fun close() {
    if (closed) return
    closed = true
    wipeNativeSecret(bytes)
  }

  private companion object {
    const val PRIVATE_KEY_LENGTH = 32
    const val HEX = "0123456789abcdef"
  }
}

internal sealed interface AndroidGeneratedPrivateKeyResult {
  data class Ready(val privateKey: AndroidGeneratedPrivateKey) : AndroidGeneratedPrivateKeyResult

  data class Failed(val reason: AndroidNativeCoreFailure) : AndroidGeneratedPrivateKeyResult
}

/** Request data is public only. Secret text is collected in the native DialogFragment. */
internal sealed interface AndroidSecretFlowRequest {
  data class CreateSeed(val wordCount: Int) : AndroidSecretFlowRequest

  data object CreatePrivateKey : AndroidSecretFlowRequest

  data object ImportMnemonic : AndroidSecretFlowRequest

  data object ImportPrivateKey : AndroidSecretFlowRequest

  data object ImportKeystore : AndroidSecretFlowRequest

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
    "createPrivateKey" -> if (value.keys == setOf("kind")) AndroidSecretFlowRequest.CreatePrivateKey else null
    "importMnemonic" -> if (value.keys == setOf("kind")) AndroidSecretFlowRequest.ImportMnemonic else null
    "importPrivateKey" -> if (value.keys == setOf("kind")) AndroidSecretFlowRequest.ImportPrivateKey else null
    "importKeystore" -> if (value.keys == setOf("kind")) AndroidSecretFlowRequest.ImportKeystore else null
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

/** A public-address admission result; no secret material participates in this decision. */
internal enum class AndroidVaultAddressAdmissionState { AVAILABLE, DUPLICATE, STALE }

private sealed interface AndroidKeystoreFileResult {
  data class Ready(val bytes: ByteBuffer) : AndroidKeystoreFileResult
  data object ResourceLimit : AndroidKeystoreFileResult
  data object Failed : AndroidKeystoreFileResult
}

/**
 * The fragment is recreated with only [sessionId] in its Bundle. Secret inputs and decrypted
 * recovery bytes never enter a Bundle, Intent, saved state, JavaScript, or logging. Clipboard
 * access is native-only and limited to deliberate Paste plus explicitly revealed private-key Copy;
 * recovery phrases never receive a copy action.
 */
internal class AndroidSecretFlowFragment : DialogFragment() {
  private var controller: AndroidSecretFlowController? = null

  override fun onCreateDialog(savedInstanceState: Bundle?): Dialog = Dialog(
    requireContext(),
    AndroidWrenSigningUi.DIALOG_THEME,
  ).also {
    it.window?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    AndroidWrenSigningUi.styleDialog(it)
    it.setOnKeyListener { _, keyCode, event ->
      keyCode == android.view.KeyEvent.KEYCODE_BACK &&
        event.action == android.view.KeyEvent.ACTION_UP &&
        controller?.interceptGeneratedPrivateKeyBack() == true
    }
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
      AndroidWrenSigningUi.configureFullScreen(this)
      setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE)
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
    // Settle React only after this host tree has been synchronously detached.
    // An async Fragment transaction can otherwise race Fabric route changes
    // after protected actions and corrupt the React mounting hierarchy.
    if (parentFragmentManager.isStateSaved) {
      dismissAllowingStateLoss()
    } else {
      dismiss()
      parentFragmentManager.executePendingTransactions()
    }
  }

  fun replaceContent(content: android.view.View) {
    (view as? android.view.ViewGroup)?.apply {
      removeAllViews()
      if (wrenMotionEnabled(context)) content.alpha = 0f
      addView(content)
      // The replacement root has its own system-bar listener. Explicitly redispatch after it is
      // attached so later native secret states cannot inherit the previous state's top padding.
      ViewCompat.requestApplyInsets(content)
      if (content.alpha == 0f) {
        content.animate().alpha(1f).setDuration(WREN_STATE_MOTION_MILLIS).start()
      }
    }
  }

  fun openKeystoreDocument() {
    startActivityForResult(
      Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "application/json"
        putExtra(Intent.EXTRA_MIME_TYPES, arrayOf("application/json", "application/octet-stream", "text/plain"))
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      },
      KEYSTORE_PICKER_REQUEST,
    )
  }

  @Deprecated("Android framework callback required for the native-only document picker")
  override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
    super.onActivityResult(requestCode, resultCode, data)
    if (requestCode != KEYSTORE_PICKER_REQUEST) return
    controller?.onKeystoreDocumentSelected(
      if (resultCode == android.app.Activity.RESULT_OK) data?.data else null,
    )
  }

  companion object {
    private const val ARG_SESSION_ID = "wren.secret-flow.session-id"
    private const val KEYSTORE_PICKER_REQUEST = 0x5752

    fun show(activity: FragmentActivity, sessionId: String): AndroidSecretFlowFragment {
      val fragment = AndroidSecretFlowFragment().apply {
        arguments = Bundle().apply { putString(ARG_SESSION_ID, sessionId) }
        isCancelable = true
      }
      check(!activity.supportFragmentManager.isStateSaved) { "activity state is already saved" }
      fragment.showNow(activity.supportFragmentManager, "wren.secret-flow.$sessionId")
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
  private val addressAdmission: (String) -> AndroidVaultAddressAdmissionState,
  private val importedAddressAdmission: (ByteBuffer) -> AndroidVaultAddressAdmissionState,
) {
  val sessionId: String = UUID.randomUUID().toString()
  private val settled = AtomicBoolean(false)
  private var fragment: AndroidSecretFlowFragment? = null
  private var createAuthorization: AndroidVaultCreateAuthorization? = null
  private var timedCreateAuthorization: AndroidVaultTimedCreateAuthorization? = null
  private var openAuthorization: AndroidVaultOpenAuthorization? = null
  private var timedOpenAuthorization: AndroidVaultTimedOpenAuthorization? = null
  private var biometricPrompt: BiometricPrompt? = null
  private var pendingSecretInput: ByteBuffer? = null
  private var pendingGeneratedPrivateKey: AndroidGeneratedPrivateKey? = null
  private var pendingGeneratedPrivateKeyAddress: String? = null
  private var generatedPrivateKeyVerificationActive = false
  private var pendingImportedPlaintext: AndroidVaultPlaintext? = null
  private var pendingImportedAddress: String? = null
  private var selectedKeystoreUri: Uri? = null
  private var documentPickerInFlight = false
  private val keystoreImportInFlight = AtomicBoolean(false)
  private var stopCaptureProtection: (() -> Unit)? = null
  private var input: EditText? = null
  private var recoveryText: TextView? = null
  private val recoveryWordViews = mutableListOf<TextView>()
  private var backupAcknowledged = false
  private var backupVaultId: String? = null
  private var createdSeedOutcome: Map<String, Any?>? = null
  private var sampledWordPositions: IntArray? = null
  private var verificationInputs: List<EditText> = emptyList()
  private var verificationFailures = 0
  private val mainHandler = Handler(Looper.getMainLooper())
  private var recoveryWarning: Runnable? = null
  private var recoveryTimeout: Runnable? = null
  private var recoveryAccessActive = false
  private var ownedClipboardLabel: String? = null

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
      AndroidSecretFlowRequest.CreatePrivateKey -> actionScreen(
        context,
        "Create private key",
        "Create a standalone EVM account. Write down and verify the key before Wren stores it.",
        "Generate private key",
        ::startGeneratePrivateKey,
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
      AndroidSecretFlowRequest.ImportKeystore -> actionScreen(
        context,
        "Import keystore file",
        "Choose a Web3 Secret Storage V3 JSON file. The file and password stay in this secure screen.",
        "Choose keystore file",
        ::startKeystorePicker,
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
        "Your wallet was saved, but setup stopped. Continue to finish.",
        "Continue setup",
        ::startRecoverInterrupted,
      )
      is AndroidSecretFlowRequest.VerifySeedBackup -> backupWarningScreen(context)
      is AndroidSecretFlowRequest.DeleteVault -> deleteWarningScreen(context)
    }
  }

  fun cancelByUser() {
    if (createdSeedOutcome == null && !cancelPendingCreate()) {
      reject(Failure.FAILED)
      return
    }
    openAuthorization?.let(coordinator::cancel)
    // A created seed is already durable even if its backup step is cancelled. Report that public
    // result so JavaScript can reconcile and later resume the native pending-backup flow.
    resolve(createdSeedOutcome ?: mapOf("outcome" to "cancelled"))
  }

  fun interceptGeneratedPrivateKeyBack(): Boolean {
    if (pendingGeneratedPrivateKey == null) return false
    showGeneratedPrivateKeyDiscardConfirmation()
    return true
  }

  fun dismissedUnexpectedly() {
    if (!settled.get()) settleLifecycleInterruption()
  }

  fun interruptForLifecycle() = settleLifecycleInterruption()

  fun clearClipboardBeforeUserLeaves() = clearOwnedPrivateKeyClipboard()

  private fun settleLifecycleInterruption() {
    // Native durability wins over presentation lifecycle. Once a seed exists, return its public
    // outcome so JavaScript can admit it; a process death can recover the same vault by ID later.
    createdSeedOutcome?.let(::resolve) ?: interrupt(Failure.INTERRUPTED)
  }

  private fun actionScreen(
    context: Context,
    title: String,
    body: String,
    action: String,
    onAction: () -> Unit,
  ): android.view.View = rootWithPinnedActions(context, 2) {
    addView(label(context, title, 26))
    addView(label(context, body, 17))
    addView(button(context, "Cancel", ::cancelByUser, secondary = true))
    addView(button(context, action, onAction))
  }

  private fun importScreen(
    context: Context,
    title: String,
    body: String,
    privateKey: Boolean,
  ): android.view.View = rootWithPinnedActions(context, 2) {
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
    addView(button(context, "Cancel", ::cancelByUser, secondary = true))
    addView(button(context, "Import", {
      if (privateKey) startImportPrivateKey() else startImportMnemonic()
    }))
  }

  private fun backupWarningScreen(
    context: Context,
    createdDuringThisFlow: Boolean = false,
  ): android.view.View = rootWithPinnedActions(context, 2) {
    addView(label(context, if (createdDuringThisFlow) "Wallet created — back it up" else "Back up your recovery phrase", 26))
    addView(label(
      context,
      "Your recovery phrase controls your funds. Anyone who sees it can take them. Wren never sees it and cannot recover it.",
      17,
    ))
    val acknowledgement = CheckBox(context).apply {
      text = "I understand that anyone who sees my phrase can take my funds."
      setTextColor(WREN_TEXT_PRIMARY)
      buttonTintList = ColorStateList(
        arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
        intArrayOf(WREN_GOLD, WREN_TEXT_MUTED),
      )
      typeface = AndroidWrenSigningUi.uiTypeface(context)
      textSize = 15f
      minHeight = dp(48)
      setPadding(dp(8), dp(8), dp(8), dp(8))
      background = panelBackground()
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
    addView(button(context, if (createdDuringThisFlow) "Finish backup later" else "Cancel", ::cancelByUser, secondary = true))
    addView(show)
  }

  private fun deleteWarningScreen(context: Context): android.view.View = rootWithPinnedActions(context, 2) {
    addView(label(context, "Permanently delete vault?", 26))
    addView(label(
      context,
      "This permanently deletes this vault and all accounts in it on this device. It does not delete blockchain funds or activity. Wren cannot recover the deleted secret.",
      17,
    ))
    val acknowledgement = CheckBox(context).apply {
      text = "I understand this permanently deletes the vault and cannot be undone."
      setTextColor(WREN_TEXT_PRIMARY)
      buttonTintList = ColorStateList(
        arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
        intArrayOf(WREN_DANGER, WREN_TEXT_MUTED),
      )
      typeface = AndroidWrenSigningUi.uiTypeface(context)
      textSize = 15f
      minHeight = dp(48)
      setPadding(dp(8), dp(8), dp(8), dp(8))
      background = panelBackground()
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
  ): ScrollView = AndroidWrenSigningUi.root(context, content)

  private fun rootWithPinnedActions(
    context: Context,
    actionCount: Int,
    content: LinearLayout.() -> Unit,
  ): android.view.View = AndroidWrenSigningUi.rootWithPinnedActions(context, actionCount, content)

  private fun label(context: Context, text: String, size: Int): TextView =
    AndroidWrenSigningUi.label(context, text, size, heading = size >= 18)

  private fun evidenceLabel(context: Context, text: String): TextView = TextView(context).apply {
    this.text = text
    setTextColor(WREN_GOLD)
    textSize = 12f
    typeface = AndroidWrenSigningUi.uiMediumTypeface(context)
    letterSpacing = 0.08f
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = dp(6) }
  }

  private fun technicalValue(context: Context, text: String): TextView = TextView(context).apply {
    this.text = text
    setTextColor(WREN_TEXT_PRIMARY)
    textSize = 16f
    typeface = AndroidWrenSigningUi.monoTypeface(context)
    setLineSpacing(dp(3).toFloat(), 1f)
    breakStrategy = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      LineBreaker.BREAK_STRATEGY_SIMPLE
    } else {
      Layout.BREAK_STRATEGY_SIMPLE
    }
    hyphenationFrequency = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      LineBreaker.HYPHENATION_FREQUENCY_NONE
    } else {
      Layout.HYPHENATION_FREQUENCY_NONE
    }
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    )
  }

  private fun button(
    context: Context,
    text: String,
    action: () -> Unit,
    secondary: Boolean = false,
    destructive: Boolean = false,
  ): Button = AndroidWrenSigningUi.button(
    context,
    text,
    secondary = secondary,
    destructive = destructive,
    action = action,
  )

  private fun hardenedSecretInput(
    context: Context,
    privateKey: Boolean,
    maxPasteUtf8Bytes: Int = MAX_SECRET_INPUT_UTF8_BYTES,
    allowPaste: Boolean = true,
    singleWord: Boolean = false,
  ): EditText = AndroidSecretEditText(context, maxPasteUtf8Bytes, allowPaste).apply {
    id = android.view.View.generateViewId()
    hint = if (privateKey) "Private key" else "Recovery phrase"
    setHintTextColor(WREN_TEXT_MUTED)
    setTextColor(WREN_TEXT_PRIMARY)
    typeface = AndroidWrenSigningUi.monoTypeface(context)
    textSize = 15f
    minHeight = dp(if (singleWord) 52 else 56)
    setPadding(dp(12), dp(if (singleWord) 10 else 14), dp(12), dp(if (singleWord) 10 else 14))
    backgroundTintList = null
    background = fieldBackground()
    isSaveEnabled = false
    freezesText = false
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      importantForAutofill = android.view.View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
      setAutofillHints(null)
    }
    val secretBase = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
    inputType = if (privateKey) {
      secretBase or InputType.TYPE_TEXT_VARIATION_PASSWORD
    } else {
      secretBase or
        InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or
        if (singleWord) 0 else InputType.TYPE_TEXT_FLAG_MULTI_LINE
    }
    if (privateKey || singleWord) setSingleLine(true)
    imeOptions = EditorInfo.IME_ACTION_DONE or EditorInfo.IME_FLAG_NO_EXTRACT_UI or
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
      } else {
        0
      }
    setPrivateImeOptions("nm")
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = dp(16) }
  }

  /** Native-only clipboard ownership is scoped to this dialog session and never persisted. */
  private fun copyPrivateKeyToClipboard(privateKey: String): Boolean {
    if (privateKey == CONCEALED_PRIVATE_KEY || !secureWindowActive()) {
      announceClipboardResult("Private key could not be copied.")
      return false
    }
    clearOwnedPrivateKeyClipboard()
    val label = "wren-private-key-$sessionId"
    val clip = ClipData.newPlainText(label, privateKey).apply {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        description.extras = PersistableBundle().apply {
          putBoolean(android.content.ClipDescription.EXTRA_IS_SENSITIVE, true)
        }
      }
    }
    if (AndroidPrivateKeyClipboardOwner.claim(
        activity,
        label,
        clip,
        PRIVATE_KEY_CLIPBOARD_TIMEOUT_MILLIS,
      )) {
      ownedClipboardLabel = label
      announceClipboardResult(
        "Private key copied. It may remain in the system clipboard after you leave Wren. " +
          "Clear it when finished.",
      )
      return true
    } else {
      announceClipboardResult("Private key could not be copied.")
      return false
    }
  }

  /** Do not disturb a newer clipboard entry: only Wren's session-labelled clip is cleared. */
  private fun clearOwnedPrivateKeyClipboard() {
    val label = ownedClipboardLabel ?: return
    ownedClipboardLabel = null
    AndroidPrivateKeyClipboardOwner.requestClear(label)
  }

  private fun announceClipboardResult(message: String) {
    Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
    fragment?.view?.announceForAccessibility(message)
  }

  private fun announceSecretInputResult(message: String) {
    Toast.makeText(activity, message, Toast.LENGTH_SHORT).show()
    input?.announceForAccessibility(message) ?: fragment?.view?.announceForAccessibility(message)
  }

  private fun startCreateSeed() {
    val wordCount = (request as? AndroidSecretFlowRequest.CreateSeed)?.wordCount ?: return
    authenticateCreate("Authorize wallet creation") {
      when (val generated = AndroidVaultSecretOperations.generateMnemonic(wordCount)) {
        // Generation happens before a vault exists. Preserve that public stage in the error code
        // rather than falsely reporting a generic secure-storage failure.
        is AndroidVaultPlaintextResult.Failed -> reject(Failure.MNEMONIC_GENERATION)
        is AndroidVaultPlaintextResult.Ready -> commitCreated(generated.plaintext, "seed", CANONICAL_PATH)
      }
    }
  }

  private fun startGeneratePrivateKey() {
    if (pendingGeneratedPrivateKey != null) return
    when (val generated = AndroidVaultSecretOperations.generatePrivateKey()) {
      is AndroidGeneratedPrivateKeyResult.Failed -> reject(Failure.FAILED)
      is AndroidGeneratedPrivateKeyResult.Ready -> {
        when (val derived = generated.privateKey.deriveAddress()) {
          is AndroidVaultPublicBytesResult.Failed -> {
            generated.privateKey.close()
            reject(Failure.FAILED)
          }
          is AndroidVaultPublicBytesResult.Ready -> {
            pendingGeneratedPrivateKey = generated.privateKey
            pendingGeneratedPrivateKeyAddress =
              AndroidSeedChildDerivationPublicAddress.checksummed(derived.bytes)
            // Predictive/system Back must never bypass the explicit destructive confirmation.
            // The key listener above still offers that review where the platform dispatches it;
            // non-cancelability is the fail-closed fallback on newer Back implementations.
            fragment?.isCancelable = false
            showGeneratedPrivateKey(
              generated.privateKey,
              pendingGeneratedPrivateKeyAddress!!,
            )
          }
        }
      }
    }
  }

  private fun showGeneratedPrivateKey(
    generated: AndroidGeneratedPrivateKey,
    address: String,
  ) {
    generatedPrivateKeyVerificationActive = false
    val view = rootWithPinnedActions(activity, actionCount = 2) {
      addView(label(activity, "Back up your private key", 26))
      addView(label(
        activity,
        "Write this key down exactly and store it somewhere private. Anyone who sees it can access this account.",
        17,
      ))
      addView(label(
        activity,
        "Your key stays hidden until you tap Show. This screen closes after ${recoveryTimeoutMillis() / 1_000} seconds.",
        16,
      ))
      // The key always occupies a multiline surface: every character remains discoverable in
      // the ordinary vertical screen scroll, and revealing it cannot resize the action layout.
      val keyValue = privateKeyDisplaySurface(activity, CONCEALED_PRIVATE_KEY).also {
        it.setTextIsSelectable(false)
        it.isLongClickable = false
        it.gravity = Gravity.CENTER_VERTICAL or Gravity.START
        it.contentDescription = "Private key hidden"
      }
      val evidence = LinearLayout(activity).apply {
        orientation = LinearLayout.VERTICAL
        background = panelBackground()
        setPadding(dp(14), dp(14), dp(14), dp(14))
        addView(evidenceLabel(activity, "ACCOUNT ADDRESS"))
        addView(technicalValue(activity, address).apply {
          contentDescription = "Account address, $address"
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply { bottomMargin = dp(18) }
        })
        addView(evidenceLabel(activity, "PRIVATE KEY"))
        addView(keyValue)
      }
      addView(evidence, LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = dp(16) })

      val continueButton = button(
        activity,
        "I've written it down",
        ::showGeneratedPrivateKeyVerification,
      ).apply { isEnabled = false }
      // A compact action slot preserves the controls' geometry without reserving a large blank
      // warning panel. Its full accessibility label names the system clipboard consequence.
      val copyButton = button(activity, "Copy", {
        if (copyPrivateKeyToClipboard(generated.displayHex())) {
          continueButton.isEnabled = true
          scheduleRecoveryTimeout()
        }
      }, secondary = true).apply {
        contentDescription = "Copy private key to the system clipboard. It may remain after you leave Wren."
      }
      val revealButton = button(activity, "Show", {}, secondary = true)
      var visible = false
      revealButton.setOnClickListener {
        if (visible) {
          cancelRecoveryTimeout()
          keyValue.text = CONCEALED_PRIVATE_KEY
          keyValue.contentDescription = "Private key hidden"
          recoveryText = null
          visible = false
          revealButton.text = "Show"
          keyValue.announceForAccessibility("Private key hidden")
        } else {
          if (!secureWindowActive()) {
            reject(Failure.INTERRUPTED)
            return@setOnClickListener
          }
          val display = generated.displayHex()
          keyValue.text = display
          keyValue.contentDescription = "Private key, $display"
          recoveryText = keyValue
          visible = true
          revealButton.text = "Hide"
          continueButton.isEnabled = true
          keyValue.announceForAccessibility("Private key shown. Keep this screen private.")
          scheduleRecoveryTimeout()
        }
      }
      addView(label(
        activity,
        "Copy puts the key on the system clipboard. Clear it when finished.",
        15,
      ))
      // Show/Hide and Copy permanently share one compact row, so the pinned outcomes never move.
      val keyActions = LinearLayout(activity).apply {
        orientation = LinearLayout.HORIZONTAL
        addView(
          revealButton,
          LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            rightMargin = dp(4)
          },
        )
        addView(
          copyButton,
          LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f).apply {
            leftMargin = dp(4)
          },
        )
        layoutParams = LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { bottomMargin = dp(12) }
      }
      addView(keyActions)
      addView(continueButton)
      addView(button(
        activity,
        "Discard account",
        ::showGeneratedPrivateKeyDiscardConfirmation,
        secondary = true,
      ))
    }
    dialogView(view)
  }

  private fun showGeneratedPrivateKeyVerification() {
    if (pendingGeneratedPrivateKey == null) return reject(Failure.INTERRUPTED)
    generatedPrivateKeyVerificationActive = true
    cancelRecoveryTimeout()
    recoveryText?.text = ""
    recoveryText?.contentDescription = null
    recoveryText = null
    val view = rootWithPinnedActions(activity, actionCount = 2) {
      addView(label(activity, "Verify your private key", 26))
      addView(label(
        activity,
        "The key is now hidden. Enter the complete key from your written or copied backup before Wren creates the account.",
        17,
      ))
      val field = hardenedSecretInput(
        activity,
        privateKey = true,
        allowPaste = true,
      )
      input = field
      addView(label(activity, "Private key", 16).apply { labelFor = field.id })
      addView(field)
      val submit = button(
        activity,
        "Verify and create account",
        ::startGeneratedPrivateKeyCommit,
      ).apply { isEnabled = false }
      field.addTextChangedListener(object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
        override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
        override fun afterTextChanged(s: Editable?) {
          val normalized = s?.filterNot(Char::isWhitespace)?.removePrefix("0x")?.removePrefix("0X")
          submit.isEnabled = normalized?.length == 64
        }
      })
      field.setOnEditorActionListener { _, actionId, _ ->
        if (actionId != EditorInfo.IME_ACTION_DONE || !submit.isEnabled) {
          return@setOnEditorActionListener false
        }
        startGeneratedPrivateKeyCommit()
        true
      }
      addView(submit)
      addView(button(
        activity,
        "Discard account",
        ::showGeneratedPrivateKeyDiscardConfirmation,
        secondary = true,
      ))
    }
    dialogView(view)
    input?.requestFocus()
  }

  private fun showGeneratedPrivateKeyDiscardConfirmation() {
    val returnToVerification = generatedPrivateKeyVerificationActive
    cancelRecoveryTimeout()
    input?.text?.clear()
    input = null
    recoveryText?.text = ""
    recoveryText?.contentDescription = null
    recoveryText = null
    dialogView(rootWithPinnedActions(activity, actionCount = 2) {
      addView(label(activity, "Discard this account?", 26))
      addView(label(
        activity,
        "This private key has not been stored. Discarding it permanently removes this unfinished account from Wren.",
        17,
      ))
      addView(button(activity, "Keep setting up", {
        if (returnToVerification) {
          showGeneratedPrivateKeyVerification()
        } else {
          val generated = pendingGeneratedPrivateKey ?: return@button reject(Failure.INTERRUPTED)
          val address = pendingGeneratedPrivateKeyAddress ?: return@button reject(Failure.INTERRUPTED)
          showGeneratedPrivateKey(generated, address)
        }
      }, secondary = true))
      addView(button(activity, "Discard account", ::cancelByUser, destructive = true))
    })
  }

  private fun startGeneratedPrivateKeyCommit() {
    val generated = pendingGeneratedPrivateKey ?: return reject(Failure.INTERRUPTED)
    val candidate = takePrivateKey(input?.text?.toString().orEmpty())
    if (candidate == null) {
      showInputError("That private key is invalid.")
      return
    }
    val matches = try {
      generated.matches(candidate)
    } finally {
      wipeNativeSecret(candidate)
    }
    if (!matches) {
      showInputError("That key does not match your saved copy. Try again.")
      return
    }
    // Exact verification is the final point where this copied key is needed. Clear it while the
    // secure field still owns focus, before system authentication can obscure clipboard identity.
    clearOwnedPrivateKeyClipboard()
    authenticateCreate("Authorize private-key creation", generatedCommit@{
      val pending = pendingGeneratedPrivateKey ?: run {
        reject(Failure.INTERRUPTED)
        return@generatedCommit
      }
      pendingGeneratedPrivateKey = null
      when (val encoded = pending.encode()) {
        is AndroidVaultPlaintextResult.Failed -> reject(Failure.FAILED)
        is AndroidVaultPlaintextResult.Ready -> {
          input?.text?.clear()
          commitCreated(encoded.plaintext, "private-key", null)
        }
      }
    })
  }

  private fun startKeystorePicker() {
    if (
      request !== AndroidSecretFlowRequest.ImportKeystore || settled.get() ||
      keystoreImportInFlight.get()
    ) return
    input?.text?.clear()
    documentPickerInFlight = true
    try {
      fragment?.openKeystoreDocument() ?: run {
        documentPickerInFlight = false
        reject(Failure.INTERRUPTED)
      }
    } catch (_: RuntimeException) {
      documentPickerInFlight = false
      reject(Failure.INTERRUPTED)
    }
  }

  fun onKeystoreDocumentSelected(uri: Uri?) {
    documentPickerInFlight = false
    if (request !== AndroidSecretFlowRequest.ImportKeystore || settled.get()) return
    if (uri == null) {
      cancelByUser()
      return
    }
    if (uri.scheme != ContentResolver.SCHEME_CONTENT) {
      reject(Failure.KEYSTORE_MALFORMED)
      return
    }
    selectedKeystoreUri = uri
    showKeystorePasswordScreen()
  }

  /** The system picker temporarily covers the app before any file/password bytes exist. */
  fun isKeystoreDocumentPickerInFlight(): Boolean =
    request === AndroidSecretFlowRequest.ImportKeystore && documentPickerInFlight &&
      pendingImportedPlaintext == null

  private fun showKeystorePasswordScreen() {
    val view = root(activity) {
      addView(label(activity, "Unlock keystore", 26))
      addView(label(
        activity,
        "Enter the password for this file. Wren supports only Web3 V3 files using PBKDF2-HMAC-SHA256 and AES-128-CTR. V1 and scrypt keystores are not supported.",
        17,
      ))
      val field = hardenedSecretInput(
        activity,
        privateKey = true,
        maxPasteUtf8Bytes = MAX_WEB3_KEYSTORE_PASSWORD_LENGTH,
      ).apply {
        hint = "Keystore password"
      }
      input = field
      addView(label(activity, "Keystore password", 16).apply { labelFor = field.id })
      addView(field)
      field.setOnEditorActionListener { _, actionId, _ ->
        if (actionId != EditorInfo.IME_ACTION_DONE) return@setOnEditorActionListener false
        startKeystoreImport()
        true
      }
      addView(button(activity, "Unlock and import", ::startKeystoreImport))
      addView(button(activity, "Choose another file", ::startKeystorePicker, secondary = true))
      addView(button(activity, "Cancel", ::cancelByUser, secondary = true))
    }
    dialogView(view)
    input?.requestFocus()
  }

  private fun startKeystoreImport() {
    val uri = selectedKeystoreUri ?: return reject(Failure.INTERRUPTED)
    val password = takeKeystorePassword(input?.text) ?: run {
      showInputError("Enter a valid keystore password of at most 1,024 UTF-8 bytes.")
      return
    }
    if (!keystoreImportInFlight.compareAndSet(false, true)) {
      wipeNativeSecret(password)
      return
    }
    input?.text?.clear()
    input?.isEnabled = false
    Thread({
      when (val read = readKeystore(uri)) {
        AndroidKeystoreFileResult.ResourceLimit -> {
          wipeNativeSecret(password)
          finishKeystoreWork { reject(Failure.KEYSTORE_RESOURCE_LIMIT) }
        }
        AndroidKeystoreFileResult.Failed -> {
          wipeNativeSecret(password)
          finishKeystoreWork { reject(Failure.KEYSTORE_MALFORMED) }
        }
        is AndroidKeystoreFileResult.Ready -> {
          val imported = AndroidVaultSecretOperations.importWeb3Keystore(read.bytes, password)
          finishKeystoreWork { handleKeystoreImport(imported) }
        }
      }
    }, "wren-keystore-import").start()
  }

  private fun finishKeystoreWork(completion: () -> Unit) {
    activity.runOnUiThread {
      keystoreImportInFlight.set(false)
      input?.isEnabled = true
      completion()
    }
  }

  private fun handleKeystoreImport(imported: AndroidWeb3KeystoreImportResult) {
    if (settled.get()) {
      if (imported is AndroidWeb3KeystoreImportResult.Ready) {
        imported.plaintext.close()
        wipeNativeSecret(imported.address)
      }
      return
    }
    when (imported) {
      is AndroidWeb3KeystoreImportResult.Failed -> when (imported.reason.status) {
        WEB3_KEYSTORE_AUTHENTICATION_FAILED -> {
          showInputError("That password did not unlock this keystore.")
        }
        WEB3_KEYSTORE_UNSUPPORTED -> reject(Failure.KEYSTORE_UNSUPPORTED)
        WEB3_KEYSTORE_RESOURCE_LIMIT -> reject(Failure.KEYSTORE_RESOURCE_LIMIT)
        else -> reject(Failure.KEYSTORE_MALFORMED)
      }
      is AndroidWeb3KeystoreImportResult.Ready -> {
        val address = addressString(imported.address)
        wipeNativeSecret(imported.address)
        when (addressAdmission(address)) {
          AndroidVaultAddressAdmissionState.DUPLICATE -> {
            imported.plaintext.close()
            reject(Failure.KEYSTORE_DUPLICATE)
          }
          AndroidVaultAddressAdmissionState.STALE -> {
            imported.plaintext.close()
            reject(Failure.INTERRUPTED)
          }
          AndroidVaultAddressAdmissionState.AVAILABLE -> {
            pendingImportedPlaintext = imported.plaintext
            pendingImportedAddress = address
            authenticateCreate("Authorize keystore import", keystoreCommit@{
              val plaintext = pendingImportedPlaintext ?: run {
                reject(Failure.INTERRUPTED)
                return@keystoreCommit
              }
              val pendingAddress = pendingImportedAddress ?: run {
                plaintext.close()
                pendingImportedPlaintext = null
                reject(Failure.INTERRUPTED)
                return@keystoreCommit
              }
              when (addressAdmission(pendingAddress)) {
                AndroidVaultAddressAdmissionState.DUPLICATE -> {
                  clearPendingKeystore()
                  if (!cancelPendingCreate()) {
                    reject(Failure.FAILED)
                  } else {
                    reject(Failure.KEYSTORE_DUPLICATE)
                  }
                }
                AndroidVaultAddressAdmissionState.STALE -> {
                  clearPendingKeystore()
                  if (!cancelPendingCreate()) reject(Failure.FAILED)
                  else reject(Failure.INTERRUPTED)
                }
                AndroidVaultAddressAdmissionState.AVAILABLE -> {
                  val operation = createAuthorization ?: run {
                    clearPendingKeystore()
                    reject(Failure.INTERRUPTED)
                    return@keystoreCommit
                  }
                  pendingImportedPlaintext = null
                  pendingImportedAddress = null
                  when (val committed = coordinator.finishCreate(operation, plaintext)) {
                    is AndroidVaultCommitResult.Failed -> reject(mapFailure(committed.reason))
                    is AndroidVaultCommitResult.Stored -> resolve(mapOf(
                      "outcome" to "created",
                      "vaultId" to committed.vaultId,
                      "accountType" to "private-key",
                      "address" to pendingAddress,
                      "derivationPath" to null,
                    ))
                  }
                }
              }
            })
          }
        }
      }
    }
  }

  private fun readKeystore(uri: Uri): AndroidKeystoreFileResult {
    val staging = ByteArray(MAX_WEB3_KEYSTORE_LENGTH + 1)
    return try {
      val descriptor = activity.contentResolver.openFileDescriptor(uri, "r")
        ?: return AndroidKeystoreFileResult.Failed
      if (descriptor.statSize > MAX_WEB3_KEYSTORE_LENGTH) {
        descriptor.close()
        return AndroidKeystoreFileResult.ResourceLimit
      }
      var total = 0
      ParcelFileDescriptor.AutoCloseInputStream(descriptor).use { stream ->
        while (total < staging.size) {
          val read = stream.read(staging, total, staging.size - total)
          if (read < 0) break
          if (read == 0) continue
          total += read
        }
      }
      if (total == 0) AndroidKeystoreFileResult.Failed
      else if (total > MAX_WEB3_KEYSTORE_LENGTH) AndroidKeystoreFileResult.ResourceLimit
      else AndroidKeystoreFileResult.Ready(ByteBuffer.allocateDirect(total).apply {
        put(staging, 0, total)
        flip()
      })
    } catch (_: Exception) {
      AndroidKeystoreFileResult.Failed
    } finally {
      staging.fill(0)
    }
  }

  private fun takeKeystorePassword(value: CharSequence?): ByteBuffer? {
    if (value.isNullOrEmpty()) return null
    val staging = ByteBuffer.allocateDirect(MAX_WEB3_KEYSTORE_PASSWORD_LENGTH)
    return try {
      val encoder = StandardCharsets.UTF_8.newEncoder()
        .onMalformedInput(CodingErrorAction.REPORT)
        .onUnmappableCharacter(CodingErrorAction.REPORT)
      val chars = CharBuffer.wrap(value)
      val encoded = encoder.encode(chars, staging, true)
      val flushed = if (encoded.isUnderflow) encoder.flush(staging) else encoded
      val length = staging.position()
      if (!flushed.isUnderflow || length !in 1..MAX_WEB3_KEYSTORE_PASSWORD_LENGTH) null
      else ByteBuffer.allocateDirect(length).apply {
        staging.flip()
        put(staging)
        flip()
      }
    } finally {
      wipeNativeSecret(staging)
    }
  }

  private fun clearPendingKeystore() {
    pendingImportedPlaintext?.close()
    pendingImportedPlaintext = null
    pendingImportedAddress = null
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
          if (abandonInvalidCreate()) showInputError("That recovery phrase is invalid.")
        }
        is AndroidVaultPlaintextResult.Ready -> {
          input?.text?.clear()
          commitCreated(
            encoded.plaintext,
            "seed",
            CANONICAL_PATH,
            preCommitAdmission = importedAddressAdmission,
          )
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
          if (abandonInvalidCreate()) showInputError("That private key is invalid.")
        }
        is AndroidVaultPlaintextResult.Ready -> {
          input?.text?.clear()
          commitCreated(
            encoded.plaintext,
            "private-key",
            null,
            preCommitAdmission = importedAddressAdmission,
          )
        }
      }
    })
  }

  private fun authenticateCreate(reason: String, afterAuthentication: () -> Unit) {
    when (val started = coordinator.beginCreate()) {
      is AndroidVaultCreateStart.Failed -> reject(mapFailure(started.reason))
      is AndroidVaultCreateStart.AuthenticateTimed -> {
        timedCreateAuthorization = started.operation
        authenticateWithoutCrypto(
          reason,
          onUserCancellation = {
            pendingSecretInput?.let(::wipeNativeSecret)
            pendingSecretInput = null
            clearPendingKeystore()
            if (!cancelPendingCreate()) reject(Failure.FAILED)
            else showAuthenticationCancelled()
          },
        ) {
          val operation = timedCreateAuthorization
            ?: return@authenticateWithoutCrypto reject(Failure.INTERRUPTED)
          timedCreateAuthorization = null
          when (val authorized = coordinator.authorizeTimedCreate(operation)) {
            is AndroidVaultCreateStart.Authorize -> {
              createAuthorization = authorized.operation
              afterAuthentication()
            }
            is AndroidVaultCreateStart.Failed -> reject(mapFailure(authorized.reason))
            is AndroidVaultCreateStart.AuthenticateTimed -> reject(Failure.AUTHENTICATION)
          }
        }
      }
      is AndroidVaultCreateStart.Authorize -> {
        createAuthorization = started.operation
        authenticate(
          reason,
          started.operation.cipher,
          onUserCancellation = {
            pendingSecretInput?.let(::wipeNativeSecret)
            pendingSecretInput = null
            clearPendingKeystore()
            if (!cancelPendingCreate()) reject(Failure.FAILED)
            else showAuthenticationCancelled()
          },
          completed = afterAuthentication,
        )
      }
    }
  }

  private fun commitCreated(
    plaintext: AndroidVaultPlaintext,
    accountType: String,
    path: String?,
    preCommitAdmission: ((ByteBuffer) -> AndroidVaultAddressAdmissionState)? = null,
  ) {
    val operation = createAuthorization ?: run {
      plaintext.close()
      reject(Failure.INTERRUPTED)
      return
    }
    val pathBuffer = directPublic(path.orEmpty())
    when (val committed = coordinator.finishCreateWithDerivedAddress(
      operation,
      plaintext,
      pathBuffer,
      preCommitAdmission,
    )) {
      is AndroidVaultCreateWithAddressResult.Failed -> {
        qualificationDiagnostic("create commit failed: ${committed.reason}")
        reject(mapFailure(committed.reason))
      }
      is AndroidVaultCreateWithAddressResult.Rejected -> when (committed.admission) {
        AndroidVaultAddressAdmissionState.DUPLICATE -> reject(Failure.IMPORT_DUPLICATE)
        AndroidVaultAddressAdmissionState.STALE -> reject(Failure.INTERRUPTED)
        AndroidVaultAddressAdmissionState.AVAILABLE -> reject(Failure.FAILED)
      }
      is AndroidVaultCreateWithAddressResult.Stored -> {
        val address = addressString(committed.address)
        val outcome = mapOf(
          "outcome" to "created",
          "vaultId" to committed.vaultId,
          "accountType" to accountType,
          "address" to address,
          "derivationPath" to path,
        )
        if (accountType == "seed" && request is AndroidSecretFlowRequest.CreateSeed) {
          // The vault is durable first. Keep the native flow open on the existing backup marker
          // path so a cancelled setup can be safely resumed after reconciliation.
          createdSeedOutcome = outcome
          backupVaultId = committed.vaultId
          dialogView(backupWarningScreen(activity, createdDuringThisFlow = true))
        } else {
          resolve(outcome)
        }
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
    val vaultId = backupVaultId ?: (request as? AndroidSecretFlowRequest.VerifySeedBackup)?.vaultId ?: return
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
    val finish: (AndroidVaultOpenAuthorization) -> Unit = finish@{ operation ->
      when (val result = coordinator.finishIdentifyAndDerive(operation)) {
        is AndroidVaultOpenResult.Failed -> {
          openAuthorization = null
          handleInterruptedRecoveryFailure(vaultId, result.reason)
        }
        is AndroidVaultOpenResult.Opened -> {
          openAuthorization = null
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
    when (val started = coordinator.beginOpen(vaultId)) {
      is AndroidVaultOpenStart.Failed -> handleInterruptedRecoveryFailure(vaultId, started.reason)
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedOpenAuthorization = started.operation
        authenticateWithoutCrypto(
          "Authorize wallet setup",
          onUserCancellation = {
            timedOpenAuthorization?.let(coordinator::cancel)
            timedOpenAuthorization = null
            showAuthenticationCancelled()
          },
        ) {
          val operation = timedOpenAuthorization
            ?: return@authenticateWithoutCrypto reject(Failure.INTERRUPTED)
          timedOpenAuthorization = null
          when (val authorized = coordinator.authorizeTimedOpen(operation)) {
            is AndroidVaultOpenStart.Ready -> {
              openAuthorization = authorized.operation
              finish(authorized.operation)
            }
            is AndroidVaultOpenStart.Failed -> handleInterruptedRecoveryFailure(
              vaultId,
              authorized.reason,
            )
            is AndroidVaultOpenStart.Authorize,
            is AndroidVaultOpenStart.AuthenticateTimed -> reject(Failure.AUTHENTICATION)
          }
        }
      }
      is AndroidVaultOpenStart.Authorize -> {
        openAuthorization = started.operation
        authenticate(
          "Authorize wallet setup",
          started.operation.cipher,
          onUserCancellation = {
            openAuthorization?.let(coordinator::cancel)
            openAuthorization = null
            showAuthenticationCancelled()
          },
        ) {
          finish(started.operation)
        }
      }
      is AndroidVaultOpenStart.Ready -> finish(started.operation)
    }
  }

  /**
   * Authentication succeeded before a tag failure reaches this branch. A missing/invalidated key
   * cannot be opened at all. Neither condition can be repaired, so the exact unadmitted vault gets
   * an explicit authenticated discard path; no reconciliation path deletes it automatically.
   */
  private fun handleInterruptedRecoveryFailure(
    vaultId: String,
    failure: AndroidVaultCoordinatorFailure,
  ) {
    if (!isIrrecoverableRecoveryFailure(failure)) {
      reject(mapFailure(failure))
      return
    }
    dialogView(root(activity) {
      addView(label(activity, "This wallet cannot be recovered", 26))
      addView(label(
        activity,
        "Its protected data or device key is damaged. Wren cannot open it. You can discard this unusable local wallet, then add another account.",
        17,
      ))
      addView(button(
        activity,
        "Discard unusable wallet",
        { discardInterruptedVault(vaultId) },
        destructive = true,
      ))
      addView(button(activity, "Keep it", ::cancelByUser, secondary = true))
    })
  }

  private fun discardInterruptedVault(vaultId: String) {
    authenticateDeviceOwner("Authorize unusable wallet removal") {
      if (settled.get()) return@authenticateDeviceOwner
      when (coordinator.deleteVault(vaultId)) {
        AndroidVaultDeleteResult.Deleted,
        AndroidVaultDeleteResult.Missing -> {
          backupMarkers.delete(vaultId)
          Toast.makeText(activity, "Unusable wallet removed.", Toast.LENGTH_SHORT).show()
          resolve(mapOf("outcome" to "cancelled"))
        }
        is AndroidVaultDeleteResult.Failed -> reject(Failure.FAILED)
      }
    }
  }

  private fun isIrrecoverableRecoveryFailure(failure: AndroidVaultCoordinatorFailure): Boolean =
    failure is AndroidVaultCoordinatorFailure.Crypto && failure.reason in setOf(
      VaultCryptoFailure.KEY_UNAVAILABLE,
      VaultCryptoFailure.KEY_INVALIDATED,
      VaultCryptoFailure.AUTHENTICATION_FAILED,
    )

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
      is AndroidVaultOpenStart.AuthenticateTimed -> {
        timedOpenAuthorization = started.operation
        authenticateWithoutCrypto(
          reason,
          onAuthenticationError = {
            timedOpenAuthorization?.let(coordinator::cancel)
            timedOpenAuthorization = null
            onAuthenticationError?.invoke() ?: reject(Failure.AUTHENTICATION)
          },
          onUserCancellation = {
            timedOpenAuthorization?.let(coordinator::cancel)
            timedOpenAuthorization = null
            onAuthenticationError?.invoke() ?: showAuthenticationCancelled()
          },
        ) {
          val operation = timedOpenAuthorization
            ?: return@authenticateWithoutCrypto reject(Failure.INTERRUPTED)
          timedOpenAuthorization = null
          when (val authorized = coordinator.authorizeTimedOpen(operation)) {
            is AndroidVaultOpenStart.Ready -> {
              openAuthorization = authorized.operation
              afterAuthentication(authorized.operation)
            }
            is AndroidVaultOpenStart.Failed -> reject(mapFailure(authorized.reason))
            is AndroidVaultOpenStart.Authorize,
            is AndroidVaultOpenStart.AuthenticateTimed -> reject(Failure.AUTHENTICATION)
          }
        }
      }
      is AndroidVaultOpenStart.Authorize -> {
        openAuthorization = started.operation
        authenticate(
          reason,
          started.operation.cipher,
          onAuthenticationError = {
            openAuthorization?.let(coordinator::cancel)
            openAuthorization = null
            onAuthenticationError?.invoke() ?: reject(Failure.AUTHENTICATION)
          },
          onUserCancellation = {
            openAuthorization?.let(coordinator::cancel)
            openAuthorization = null
            onAuthenticationError?.invoke() ?: showAuthenticationCancelled()
          },
        ) {
          afterAuthentication(started.operation)
        }
      }
      is AndroidVaultOpenStart.Ready -> {
        openAuthorization = started.operation
        afterAuthentication(started.operation)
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
          if (
            !settled.get() &&
            AndroidKeystoreAuthentication.acceptsCrypto(cipher, result) &&
            secureWindowActive()
          ) {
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

  private fun authenticateWithoutCrypto(
    reason: String,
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
          if (
            !settled.get() &&
            AndroidKeystoreAuthentication.acceptsPrompt(result) &&
            secureWindowActive()
          ) {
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
    ).also { it.authenticate(info) }
  }

  /** A deletion does not decrypt material, so it uses a new device-owner prompt without a Cipher. */
  private fun authenticateDeviceOwner(reason: String, completed: () -> Unit) {
    authenticateWithoutCrypto(
      reason,
      onUserCancellation = { resolve(mapOf("outcome" to "cancelled")) },
      completed = completed,
    )
  }

  private fun showRecovery(title: String, secret: AndroidNativeSecret, privateKey: Boolean) {
    if (!secureWindowActive()) {
      secret.close()
      return reject(Failure.INTERRUPTED)
    }
    val value = secret.consume { bytes ->
      if (privateKey) "0x${bytesToHex(bytes)}" else bytesToUtf8(bytes)
    }
    // Android text rendering necessarily retains implementation-managed character copies while
    // visible. We clear the widget on every exit; only private keys receive the explicit bounded
    // native clipboard action below, and no secret receives a share action.
    val view = root(activity) {
      addView(label(activity, title, 26))
      addView(label(activity, "Keep this private. Anyone who sees it can access your wallet.", 17))
      addView(label(activity, recoveryTimeoutCopy(), 16))
      if (privateKey) {
        val visibleRecovery = privateKeyDisplaySurface(activity, value).also {
          it.setTextIsSelectable(false)
          it.isLongClickable = false
          styleSecretDisplay(it)
        }
        recoveryText = visibleRecovery
        addView(visibleRecovery)
        addView(label(
          activity,
          "Copy puts your private key on the system clipboard. It may remain after you leave Wren. " +
            "Replace or clear it when finished.",
          16,
        ))
        // The native reveal already required fresh device authentication. Mnemonics deliberately
        // never receive a clipboard action.
        addView(button(
          activity,
          "Copy private key",
          { copyPrivateKeyToClipboard(value) },
          secondary = true,
        ))
      } else {
        val grid = mnemonicGrid(activity, value)
        recoveryText = recoveryWordViews.firstOrNull()
        addView(grid)
      }
      addView(button(activity, "Done", action = { resolve(mapOf("outcome" to "completed")) }))
    }
    dialogView(view)
    if (fragment?.view != null) scheduleRecoveryTimeout()
  }

  private fun showBackupPhrase(vaultId: String, secret: AndroidNativeSecret) {
    if (!secureWindowActive()) {
      secret.close()
      return reject(Failure.INTERRUPTED)
    }
    val phrase = secret.consume(::bytesToUtf8)
    val wordCount = phrase.trim().split(Regex("\\s+")).size
    val positions = sampleBackupPositions(wordCount) ?: run {
      reject(Failure.FAILED)
      return
    }
    backupVaultId = vaultId
    sampledWordPositions = positions
    val view = rootWithPinnedActions(activity, actionCount = 2) {
      addView(label(activity, "Back up your recovery phrase", 26))
      addView(label(
        activity,
        "Write these words down in order and store them somewhere private and secure. Do not copy or share them.",
        17,
      ))
      addView(label(activity, recoveryTimeoutCopy(), 16))
      val grid = mnemonicGrid(activity, phrase)
      recoveryText = recoveryWordViews.firstOrNull()
      addView(grid)
      addView(button(activity, "I've written it down", ::showBackupVerification))
      addView(button(activity, "Finish backup later", ::cancelByUser, secondary = true))
    }
    dialogView(view)
    if (fragment?.view != null) scheduleRecoveryTimeout()
  }

  private fun showBackupVerification() {
    val positions = sampledWordPositions ?: return reject(Failure.INTERRUPTED)
    cancelRecoveryTimeout()
    recoveryText?.text = ""
    recoveryText?.contentDescription = null
    recoveryText = null
    recoveryWordViews.forEach {
      it.text = ""
      it.contentDescription = null
    }
    recoveryWordViews.clear()
    verificationInputs = emptyList()
    val view = rootWithPinnedActions(activity, actionCount = 2) {
      addView(label(activity, "Verify backup", 26))
      addView(label(
        activity,
        "The phrase is now hidden. Enter the requested words from your written copy.",
        17,
      ))
      val fields = mutableListOf<EditText>()
      val columns = backupVerificationColumns(
        activity.resources.configuration.screenWidthDp,
        activity.resources.configuration.fontScale,
      )
      positions.toList().chunked(columns).forEach { rowPositions ->
        val row = LinearLayout(activity).apply {
          orientation = LinearLayout.HORIZONTAL
          isBaselineAligned = false
          layoutParams = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply { bottomMargin = dp(8) }
        }
        rowPositions.forEachIndexed { columnIndex, position ->
          val field = hardenedSecretInput(
            activity,
            privateKey = false,
            singleWord = true,
          ).apply {
            hint = ""
            layoutParams = LinearLayout.LayoutParams(
              LinearLayout.LayoutParams.MATCH_PARENT,
              LinearLayout.LayoutParams.WRAP_CONTENT,
            )
          }
          val cell = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(
              0,
              LinearLayout.LayoutParams.WRAP_CONTENT,
              1f,
            ).apply {
              if (columnIndex > 0) leftMargin = dp(4)
              if (columnIndex < rowPositions.lastIndex) rightMargin = dp(4)
            }
            addView(label(activity, "Word ${position + 1}", 16).apply {
              labelFor = field.id
              (layoutParams as LinearLayout.LayoutParams).apply {
                topMargin = 0
                bottomMargin = dp(4)
              }
            })
            addView(field)
          }
          row.addView(cell)
          fields += field
        }
        addView(row)
      }
      verificationInputs = fields
      val submit = button(activity, "Verify backup", ::startBackupComparison).apply { isEnabled = false }
      fields.forEachIndexed { index, field ->
        val next = fields.getOrNull(index + 1)
        field.imeOptions =
          (if (next == null) EditorInfo.IME_ACTION_DONE else EditorInfo.IME_ACTION_NEXT) or
          EditorInfo.IME_FLAG_NO_EXTRACT_UI or
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
          } else {
            0
          }
        field.nextFocusForwardId = next?.id ?: android.view.View.NO_ID
        field.setOnEditorActionListener { _, actionId, _ ->
          when (actionId) {
            EditorInfo.IME_ACTION_NEXT -> next?.requestFocus() == true
            EditorInfo.IME_ACTION_DONE -> {
              if (submit.isEnabled) startBackupComparison()
              true
            }
            else -> false
          }
        }
        field.addTextChangedListener(object : TextWatcher {
          override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) = Unit
          override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) = Unit
          override fun afterTextChanged(s: Editable?) {
            submit.isEnabled = fields.all { it.text?.isNotEmpty() == true }
          }
        })
      }
      addView(submit)
      addView(button(activity, "Finish backup later", ::cancelByUser, secondary = true))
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
        resolve(createdSeedOutcome ?: mapOf("outcome" to "completed"))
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
      "Authentication ended. Nothing changed. You can try again."
    verificationInputs.firstOrNull()?.requestFocus()
  }

  private fun showAuthenticationCancelled() {
    val message = "Authentication ended. Nothing changed. You can try again."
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
      addView(label(activity, "Could not verify backup", 26))
      addView(label(
        activity,
        if (createdSeedOutcome != null) {
          "Your wallet is stored securely. You can finish the backup later in Wren."
        } else {
          "Your wallet is unchanged."
        },
        17,
      ))
      addView(button(activity, "Dismiss", {
        createdSeedOutcome?.let(::resolve) ?: reject(Failure.FAILED)
      }))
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

  private fun abandonInvalidCreate(): Boolean = if (cancelPendingCreate()) {
    true
  } else {
    reject(Failure.FAILED)
    false
  }

  private fun cancelPendingCreate(): Boolean {
    val timedOperation = timedCreateAuthorization
    timedCreateAuthorization = null
    if (timedOperation != null) {
      val result = coordinator.cancel(timedOperation)
      return result !is AndroidVaultCommitResult.Failed ||
        result.reason != AndroidVaultCoordinatorFailure.CleanupFailed
    }
    val operation = createAuthorization ?: return true
    createAuthorization = null
    val result = coordinator.cancel(operation)
    return result !is AndroidVaultCommitResult.Failed ||
      result.reason != AndroidVaultCoordinatorFailure.CleanupFailed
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
    // The native vault is already durable. JavaScript must receive its exact public outcome so it
    // can admit or recover the wallet; presentation/security teardown must never claim no change.
    createdSeedOutcome?.let {
      resolve(it)
      return
    }
    val terminalFailure = if (cancelPendingCreate()) failure else Failure.FAILED
    qualificationDiagnostic("terminal failure: ${terminalFailure.code}")
    if (!settled.compareAndSet(false, true)) return
    clearUiSecrets()
    timedOpenAuthorization?.let(coordinator::cancel)
    timedOpenAuthorization = null
    openAuthorization?.let(coordinator::cancel)
    AndroidSecretFlowRegistry.remove(sessionId)
    fragment?.closeFromController()
    onSettled()
    promise.reject(terminalFailure.code, terminalFailure.message, null)
  }

  private fun interrupt(failure: Failure) = reject(failure)

  private fun qualificationDiagnostic(message: String) {
    if (BuildConfig.WREN_QUALIFICATION_BUILD) Log.w("WrenSecretFlow", message)
  }

  private fun clearUiSecrets() {
    cancelRecoveryTimeout()
    clearOwnedPrivateKeyClipboard()
    unregisterCaptureProtection()
    biometricPrompt?.cancelAuthentication()
    biometricPrompt = null
    timedCreateAuthorization = null
    pendingSecretInput?.let(::wipeNativeSecret)
    pendingSecretInput = null
    pendingGeneratedPrivateKey?.close()
    pendingGeneratedPrivateKey = null
    pendingGeneratedPrivateKeyAddress = null
    generatedPrivateKeyVerificationActive = false
    fragment?.isCancelable = true
    clearPendingKeystore()
    selectedKeystoreUri = null
    documentPickerInFlight = false
    keystoreImportInFlight.set(false)
    input?.text?.clear()
    input = null
    recoveryText?.text = ""
    recoveryText = null
    recoveryWordViews.forEach {
      it.text = ""
      it.contentDescription = null
    }
    recoveryWordViews.clear()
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
      val sampleSize = 6
      val picked = sortedSetOf<Int>()
      while (picked.size < sampleSize) picked += secureRandom.nextInt(wordCount)
      picked.toIntArray()
    }
    else -> null
  }

  /** Secret exposure is timed; setup metadata and verification input remain untimed. */
  private fun scheduleRecoveryTimeout() {
    cancelRecoveryTimeout()
    recoveryAccessActive = true
    val duration = recoveryTimeoutMillis()
    val warning = Runnable {
      recoveryWarning = null
      if (!settled.get() && recoveryAccessActive) {
        (recoveryText ?: fragment?.view)
          ?.announceForAccessibility("This screen will close in 30 seconds.")
      }
    }
    val timeout = Runnable {
      recoveryTimeout = null
      if (!settled.get() && recoveryAccessActive) {
        (recoveryText ?: fragment?.view)
          ?.announceForAccessibility("For your security, this screen is closing.")
        val close = Runnable {
          recoveryTimeout = null
          if (!settled.get() && recoveryAccessActive) reject(Failure.INTERRUPTED)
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
    recoveryAccessActive = false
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

  private fun secureWindowActive(): Boolean =
    ((fragment?.dialog?.window?.attributes?.flags ?: 0) and
      WindowManager.LayoutParams.FLAG_SECURE) != 0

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
    MNEMONIC_GENERATION(
      "E_SECRET_FLOW_MNEMONIC_GENERATION",
      "Recovery phrase generation failed. No wallet was added. Try again.",
    ),
    FAILED("E_SECRET_FLOW_FAILED", "The secure wallet operation could not be completed."),
    KEYSTORE_MALFORMED("E_KEYSTORE_MALFORMED", "This is not a supported Web3 V3 keystore."),
    KEYSTORE_RESOURCE_LIMIT("E_KEYSTORE_RESOURCE_LIMIT", "The keystore exceeds a secure import limit."),
    KEYSTORE_UNSUPPORTED("E_KEYSTORE_UNSUPPORTED", "Only PBKDF2 Web3 V3 keystores are supported."),
    KEYSTORE_DUPLICATE("E_KEYSTORE_DUPLICATE", "That account already exists in Wren."),
    IMPORT_DUPLICATE("E_SECRET_FLOW_DUPLICATE", "That account already exists in Wren."),
  }

  private fun buttonBackground(
    secondary: Boolean,
    destructive: Boolean,
  ): StateListDrawable = StateListDrawable().apply {
    fun shape(color: Int, stroke: Int? = null) = GradientDrawable().apply {
      setColor(color)
      cornerRadius = dp(9).toFloat()
      if (stroke != null) setStroke(dp(1), stroke)
    }
    fun tactileShape(color: Int, lightEdge: Int): LayerDrawable = LayerDrawable(
      arrayOf(
        shape(AndroidWrenSigningUi.bevelDeep),
        shape(color, lightEdge),
      ),
    ).apply {
      setLayerInset(1, 0, 0, dp(1), dp(2))
    }
    val normal = when {
      secondary -> tactileShape(WREN_ELEVATED, AndroidWrenSigningUi.bevelLight)
      destructive -> tactileShape(WREN_DANGER, WREN_DANGER)
      else -> tactileShape(WREN_GOLD, AndroidWrenSigningUi.goldEdge)
    }
    val pressed = when {
      secondary -> shape(WREN_ELEVATED, WREN_GOLD)
      destructive -> shape(AndroidWrenSigningUi.clayActive)
      else -> shape(WREN_GOLD_ACTIVE)
    }
    addState(
      intArrayOf(-android.R.attr.state_enabled),
      tactileShape(DISABLED_BACKGROUND, WREN_BORDER),
    )
    addState(intArrayOf(android.R.attr.state_pressed), pressed)
    addState(intArrayOf(), normal)
  }

  private fun fieldBackground(): StateListDrawable = StateListDrawable().apply {
    fun shape(stroke: Int) = GradientDrawable().apply {
      setColor(WREN_INSET)
      cornerRadius = dp(9).toFloat()
      setStroke(dp(1), stroke)
    }
    addState(intArrayOf(android.R.attr.state_focused), shape(WREN_GOLD))
    addState(intArrayOf(-android.R.attr.state_enabled), shape(WREN_ELEVATED))
    addState(intArrayOf(), shape(WREN_BORDER))
  }

  private fun panelBackground(): GradientDrawable = GradientDrawable().apply {
    setColor(WREN_PANEL)
    cornerRadius = dp(10).toFloat()
    setStroke(dp(1), WREN_BORDER)
  }

  private fun mnemonicGrid(context: Context, phrase: String): LinearLayout {
    recoveryWordViews.forEach {
      it.text = ""
      it.contentDescription = null
    }
    recoveryWordViews.clear()
    val rows = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = dp(16) }
    }
    phrase.trim().split(Regex("\\s+")).chunked(2).forEachIndexed { rowIndex, words ->
      val row = LinearLayout(context).apply {
        orientation = LinearLayout.HORIZONTAL
        weightSum = 2f
        layoutParams = LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { bottomMargin = dp(8) }
      }
      words.forEachIndexed { columnIndex, word ->
        val position = rowIndex * 2 + columnIndex + 1
        val indexText = "$position.  "
        val cell = TextView(context).apply {
          text = SpannableString("$indexText$word").apply {
            setSpan(
              ForegroundColorSpan(WREN_TEXT_MUTED),
              0,
              indexText.length,
              Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
            )
            setSpan(
              TypefaceSpan("monospace"),
              indexText.length,
              length,
              Spannable.SPAN_EXCLUSIVE_EXCLUSIVE,
            )
          }
          contentDescription = "Word $position, $word"
          setTextColor(WREN_TEXT_PRIMARY)
          textSize = 16f
          typeface = AndroidWrenSigningUi.uiMediumTypeface(context)
          minHeight = dp(48)
          gravity = Gravity.CENTER_VERTICAL
          setPadding(dp(12), dp(10), dp(12), dp(10))
          background = panelBackground()
          setTextIsSelectable(false)
          isLongClickable = false
          layoutParams = LinearLayout.LayoutParams(
            0,
            LinearLayout.LayoutParams.WRAP_CONTENT,
            1f,
          ).apply {
            if (columnIndex == 0) rightMargin = dp(4) else leftMargin = dp(4)
          }
        }
        recoveryWordViews += cell
        row.addView(cell)
      }
      rows.addView(row)
    }
    return rows
  }

  private fun styleSecretDisplay(view: TextView) {
    view.background = panelBackground()
    view.setPadding(dp(14), dp(14), dp(14), dp(14))
    view.setLineSpacing(dp(3).toFloat(), 1f)
    view.breakStrategy = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      LineBreaker.BREAK_STRATEGY_SIMPLE
    } else {
      Layout.BREAK_STRATEGY_SIMPLE
    }
    view.hyphenationFrequency = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      LineBreaker.HYPHENATION_FREQUENCY_NONE
    } else {
      Layout.HYPHENATION_FREQUENCY_NONE
    }
  }

  private fun privateKeyDisplaySurface(context: Context, value: String): TextView {
    val geometry = privateKeyDisplayGeometry(
      context.resources.configuration.screenWidthDp,
      context.resources.configuration.fontScale,
    )
    return technicalValue(context, value).apply {
      setSingleLine(false)
      setHorizontallyScrolling(false)
      ellipsize = null
      minLines = geometry.minimumLines
      setTextIsSelectable(false)
      isLongClickable = false
    }
  }

  private companion object {
    const val CANONICAL_PATH = "m/44'/60'/0'/0/0"
    const val RECOVERY_TIMEOUT_MILLIS = 60_000L
    const val ACCESSIBLE_RECOVERY_TIMEOUT_MILLIS = 120_000L
    const val RECOVERY_WARNING_LEAD_MILLIS = 30_000L
    const val ACCESSIBILITY_ANNOUNCEMENT_MILLIS = 1_000L
    const val PRIVATE_KEY_CLIPBOARD_TIMEOUT_MILLIS = 60_000L
    const val MAX_BACKUP_COMPARISON_FAILURES = 3
    const val MAX_SECRET_INPUT_UTF8_BYTES = 256
    const val MAX_WEB3_KEYSTORE_LENGTH = 65_536
    const val MAX_WEB3_KEYSTORE_PASSWORD_LENGTH = 1_024
    const val WEB3_KEYSTORE_MALFORMED = 122
    const val WEB3_KEYSTORE_RESOURCE_LIMIT = 123
    const val WEB3_KEYSTORE_UNSUPPORTED = 124
    const val WEB3_KEYSTORE_AUTHENTICATION_FAILED = 125
    const val SPACE_BYTE = 0x20
    const val CONCEALED_PRIVATE_KEY = "•••• •••• •••• ••••"
    val WREN_CANVAS: Int = AndroidWrenSigningUi.canvas
    val WREN_INSET: Int = AndroidWrenSigningUi.inset
    val WREN_ELEVATED: Int = AndroidWrenSigningUi.elevated
    val WREN_PANEL: Int = AndroidWrenSigningUi.panel
    val WREN_BORDER: Int = AndroidWrenSigningUi.border
    val WREN_TEXT_PRIMARY: Int = AndroidWrenSigningUi.textPrimary
    val WREN_TEXT_SECONDARY: Int = AndroidWrenSigningUi.textSecondary
    val WREN_TEXT_MUTED: Int = AndroidWrenSigningUi.textMuted
    val WREN_TEXT_DISABLED: Int = AndroidWrenSigningUi.textDisabled
    val WREN_GOLD: Int = AndroidWrenSigningUi.gold
    val WREN_GOLD_ACTIVE: Int = AndroidWrenSigningUi.goldActive
    val WREN_DANGER: Int = AndroidWrenSigningUi.clay
    val DISABLED_BACKGROUND: Int = WREN_ELEVATED
    val secureRandom = SecureRandom()
  }
}

private fun wrenMotionEnabled(context: Context): Boolean = try {
  Settings.Global.getFloat(
    context.contentResolver,
    Settings.Global.ANIMATOR_DURATION_SCALE,
    1f,
  ) > 0f
} catch (_: RuntimeException) {
  false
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
