package io.github.jorphex.wren.vault

import android.content.Context
import android.view.View
import android.widget.Button
import android.widget.LinearLayout

internal data class AndroidTransactionReviewFact(
  val label: String,
  val value: String,
  val monospace: Boolean = false,
  val note: String? = null,
)

internal data class AndroidTransactionReviewFee(
  val amount: String,
  val quoted: Boolean,
  val custom: Boolean,
  val totalDebit: String? = null,
  val balanceAfter: AndroidTransactionReviewFact? = null,
  val note: String? = null,
)

internal data class AndroidTransactionReview(
  val title: String,
  val network: String,
  val signerAddress: String,
  val changes: List<AndroidTransactionReviewFact>,
  val destination: List<AndroidTransactionReviewFact>,
  val fee: AndroidTransactionReviewFee,
  val warnings: List<String>,
  val changeNote: String? = null,
  val simulationContext: String? = null,
  val signLabel: String = "Sign and send",
  val addressSafety: AndroidAddressSafetyHints = emptyMap(),
  val anchoredCall: Boolean = false,
)

internal data class AndroidTransactionReviewView(
  val root: View,
  val approve: Button,
  val details: LinearLayout,
)

/** Renders public review facts supplied by the native transaction controllers. */
internal object AndroidTransactionReviewUi {
  fun create(
    context: Context,
    review: AndroidTransactionReview,
    disclose: (LinearLayout) -> Unit,
    acknowledge: (LinearLayout) -> Unit = {},
    onCancel: () -> Unit,
    onApprove: () -> Unit,
  ): AndroidTransactionReviewView {
    lateinit var approve: Button
    lateinit var details: LinearLayout
    val root = AndroidWrenSigningUi.rootWithPinnedActions(context, 2) {
      addView(AndroidWrenSigningUi.label(context, review.title, 28, heading = true))
      val execution = if (review.anchoredCall) "RPC call checked" else "Simulation passed"
      addView(AndroidWrenSigningUi.contextLine(context, "${review.network} · $execution"))
      addView(AndroidWrenSigningUi.collection(
        context,
        "Estimated changes",
        emphasized = review.changes.isNotEmpty(),
      ) {
        review.changeNote?.let { addView(AndroidWrenSigningUi.contextLine(context, it)) }
        review.changes.forEach { addFact(context, it, strong = true) }
      })
      addView(AndroidWrenSigningUi.collection(context, "Transaction") {
        addFact(context, AndroidTransactionReviewFact("From", review.signerAddress, monospace = true))
        review.destination.forEach { addFact(context, it, addressSafety = review.addressSafety) }
      })
      addView(AndroidWrenSigningUi.collection(context, "Fee") {
        val fee = review.fee
        val label = if (fee.quoted) "Network fee at current quote" else "Network fee (max)"
        addFact(context, AndroidTransactionReviewFact(
          if (fee.custom) "$label · Custom" else label,
          fee.amount,
          note = fee.note,
        ), strong = true)
        fee.totalDebit?.let {
          addFact(context, AndroidTransactionReviewFact(
            if (fee.quoted) "Total debit at quoted fees" else "Maximum total debit",
            it,
          ))
        }
        fee.balanceAfter?.let { addFact(context, it) }
        review.simulationContext?.let { addView(AndroidWrenSigningUi.contextLine(context, it)) }
      })
      val inset = (10 * context.resources.displayMetrics.density).toInt()
      details = AndroidWrenSigningUi.vertical(context).apply {
        (layoutParams as LinearLayout.LayoutParams).topMargin = inset
        background = AndroidWrenSigningUi.panelBackground(context, insetPanel = true)
        setPadding(inset, inset, inset, 0)
      }
      lateinit var disclosure: Button
      disclosure = AndroidWrenSigningUi.disclosure(context, "Show transaction details") {
        disclosure.visibility = View.GONE
        val note = if (review.anchoredCall) "Your configured RPC checked the call at a fixed block. Results can change."
          else "Simulation used your configured RPC. Results can change."
        details.addView(AndroidWrenSigningUi.contextLine(context, note))
        disclose(details)
        details.announceForAccessibility("Transaction details shown")
      }
      details.addView(disclosure)
      addView(details)
      if (review.warnings.isNotEmpty()) {
        addView(AndroidWrenSigningUi.riskNotice(context, review.warnings))
      }
      acknowledge(this)
      addView(AndroidWrenSigningUi.button(context, "Cancel", secondary = true, action = onCancel))
      approve = AndroidWrenSigningUi.button(context, review.signLabel, action = onApprove)
      addView(approve)
    }
    return AndroidTransactionReviewView(root, approve, details)
  }

  private fun LinearLayout.addFact(
    context: Context,
    fact: AndroidTransactionReviewFact,
    strong: Boolean = false,
    addressSafety: AndroidAddressSafetyHints = emptyMap(),
  ) {
    addView(AndroidWrenSigningUi.fact(context, fact.label, fact.value, fact.monospace, strong, addressSafety))
    fact.note?.let { addView(AndroidWrenSigningUi.contextLine(context, it)) }
  }
}
