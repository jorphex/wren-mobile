package io.github.jorphex.wren.vault

import android.app.Dialog
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.text.LineBreaker
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.LayerDrawable
import android.graphics.drawable.StateListDrawable
import android.os.Build
import android.provider.Settings
import android.text.Layout
import android.text.SpannableString
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.res.ResourcesCompat
import androidx.core.view.ViewCompat
import androidx.core.widget.CompoundButtonCompat
import androidx.core.widget.TextViewCompat
import kotlin.math.roundToInt

internal enum class AndroidWrenSigningTextRole {
  TITLE,
  SECTION,
  FACT_LABEL,
  BODY,
  PRIMARY_FACT,
  TECHNICAL,
}

/** Pure semantic-role policy, kept independently JVM-testable from Android rendering. */
internal object AndroidWrenSigningPresentationPolicy {
  const val STATE_MOTION_MILLIS = 120L
  const val TACTILE_MOTION_MILLIS = 90L

  fun labelRole(size: Int, heading: Boolean): AndroidWrenSigningTextRole = when {
    heading && size >= 24 -> AndroidWrenSigningTextRole.TITLE
    heading && size >= 18 -> AndroidWrenSigningTextRole.SECTION
    heading -> AndroidWrenSigningTextRole.FACT_LABEL
    else -> AndroidWrenSigningTextRole.BODY
  }

  fun valueRole(monospace: Boolean, strong: Boolean): AndroidWrenSigningTextRole = when {
    strong -> AndroidWrenSigningTextRole.PRIMARY_FACT
    monospace -> AndroidWrenSigningTextRole.TECHNICAL
    else -> AndroidWrenSigningTextRole.BODY
  }
}

/** Presentation-only visual grammar shared by native signing and transaction-review surfaces. */
internal object AndroidWrenSigningUi {
  val DIALOG_THEME: Int = android.R.style.Theme_Material_NoActionBar
  private const val ACTION_RADIUS_DP = 9
  private const val ACTION_ELEVATION_DP = 1

  val canvas: Int = Color.rgb(7, 9, 7)
  val inset: Int = Color.rgb(7, 10, 8)
  val elevated: Int = Color.rgb(20, 26, 22)
  private val active: Int = Color.rgb(32, 42, 35)
  val panel: Int = Color.rgb(23, 29, 25)
  val border: Int = Color.rgb(43, 53, 45)
  val bevelLight: Int = Color.rgb(57, 69, 60)
  private val bevelDark: Int = Color.rgb(23, 30, 25)
  val bevelDeep: Int = Color.rgb(5, 8, 6)
  val textPrimary: Int = Color.rgb(242, 244, 239)
  val textSecondary: Int = Color.rgb(208, 214, 206)
  val textMuted: Int = Color.rgb(137, 149, 139)
  val textDisabled: Int = Color.rgb(110, 121, 111)
  private val textInverse: Int = Color.rgb(17, 20, 14)
  val gold: Int = Color.rgb(166, 138, 97)
  val goldEdge: Int = Color.rgb(183, 154, 112)
  val goldActive: Int = Color.rgb(148, 121, 83)
  private val primaryBevelDark: Int = Color.rgb(129, 106, 71)
  private val primaryBevelDeep: Int = Color.rgb(81, 62, 40)
  val clay: Int = Color.rgb(223, 131, 119)
  val clayActive: Int = Color.rgb(195, 105, 96)

  // The protected Android presenters use the same bundled masters as React Native.
  // ResourcesCompat caches the immutable typefaces without retaining an Activity.
  fun uiTypeface(context: Context): Typeface =
    requireNotNull(ResourcesCompat.getFont(context, R.font.wren_body))
  fun uiMediumTypeface(context: Context): Typeface =
    requireNotNull(ResourcesCompat.getFont(context, R.font.wren_medium))
  fun monoTypeface(context: Context): Typeface =
    requireNotNull(ResourcesCompat.getFont(context, R.font.wren_mono))

  @Suppress("DEPRECATION")
  fun styleDialog(dialog: Dialog) {
    dialog.window?.apply {
      setWindowAnimations(
        if (motionEnabled(dialog.context)) R.style.WrenSecureDialogAnimation else 0,
      )
      statusBarColor = canvas
      navigationBarColor = canvas
    }
    dialog.setCanceledOnTouchOutside(false)
  }

  fun configureFullScreen(window: Window?) {
    window?.setWindowAnimations(
      if (motionEnabled(window.context)) R.style.WrenSecureDialogAnimation else 0,
    )
    window?.setLayout(
      WindowManager.LayoutParams.MATCH_PARENT,
      WindowManager.LayoutParams.MATCH_PARENT,
    )
  }

  fun root(
    context: Context,
    content: LinearLayout.() -> Unit,
  ): ScrollView {
    val body = vertical(context).apply {
      gravity = Gravity.TOP
      setPadding(context.dp(16), context.dp(12), context.dp(16), context.dp(16))
      setBackgroundColor(canvas)
      content()
    }
    return ScrollView(context).apply {
      isFillViewport = true
      clipToPadding = true
      setBackgroundColor(canvas)
      addView(
        body,
        FrameLayout.LayoutParams(
          FrameLayout.LayoutParams.MATCH_PARENT,
          FrameLayout.LayoutParams.WRAP_CONTENT,
        ),
      )
      setOnApplyWindowInsetsListener { _, insets ->
        val bars = systemBarInsets(insets)
        setPadding(bars[0], bars[1], bars[2], bars[3])
        body.setPadding(
          context.dp(16),
          context.dp(12),
          context.dp(16),
          context.dp(16),
        )
        insets
      }
      val title = body.getChildAt(0) as TextView
      title.isFocusable = true
      ViewCompat.setAccessibilityPaneTitle(this, title.text)
      if (motionEnabled(context)) {
        alpha = 0f
        animate()
          .alpha(1f)
          .setDuration(AndroidWrenSigningPresentationPolicy.STATE_MOTION_MILLIS)
          .start()
      }
    }
  }

  /** Keeps final review actions reachable while the evidence above them scrolls. */
  fun rootWithPinnedActions(
    context: Context,
    actionCount: Int,
    content: LinearLayout.() -> Unit,
  ): View {
    require(actionCount > 0)
    val scroll = root(context, content)
    val body = scroll.getChildAt(0) as LinearLayout
    require(body.childCount >= actionCount)
    val actions = (body.childCount - actionCount until body.childCount)
      .map(body::getChildAt)
    actions.forEach(body::removeView)

    val stackActions = actionCount != 2 ||
      context.resources.configuration.fontScale >= 1.25f ||
      context.resources.configuration.screenWidthDp < 360
    val footer = LinearLayout(context).apply {
      orientation = if (stackActions) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      )
      setBackgroundColor(canvas)
      setPadding(context.dp(16), context.dp(10), context.dp(16), context.dp(12))
      actions.forEachIndexed { index, action ->
        action.layoutParams = if (stackActions) {
          LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT,
            LinearLayout.LayoutParams.WRAP_CONTENT,
          ).apply { bottomMargin = if (index == actions.lastIndex) 0 else context.dp(8) }
        } else {
          LinearLayout.LayoutParams(
            0,
            LinearLayout.LayoutParams.MATCH_PARENT,
            1f,
          ).apply { marginStart = if (index == 0) 0 else context.dp(10) }
        }
        addView(action)
      }
    }
    val layout = vertical(context).apply {
      layoutParams = ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
      setBackgroundColor(canvas)
      addView(
        scroll,
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          0,
          1f,
        ),
      )
      addView(
        View(context).apply { setBackgroundColor(border) },
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          context.dp(1),
        ),
      )
      addView(
        footer,
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        ),
      )
    }
    scroll.setOnApplyWindowInsetsListener { _, insets ->
      val bars = systemBarInsets(insets)
      scroll.setPadding(bars[0], bars[1], bars[2], 0)
      body.setPadding(
        context.dp(16),
        context.dp(12),
        context.dp(16),
        context.dp(12),
      )
      insets
    }
    layout.setOnApplyWindowInsetsListener { _, insets ->
      val bars = systemBarInsets(insets)
      footer.setPadding(
        context.dp(16) + bars[0],
        context.dp(8),
        context.dp(16) + bars[2],
        context.dp(12) + bars[3],
      )
      insets
    }
    return layout
  }

  fun vertical(context: Context): LinearLayout = LinearLayout(context).apply {
    orientation = LinearLayout.VERTICAL
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    )
  }

  /** One passive collection, with its label inside the same quiet frame. */
  fun collection(
    context: Context,
    title: String,
    emphasized: Boolean = false,
    content: LinearLayout.() -> Unit,
  ): LinearLayout = vertical(context).apply {
    background = if (emphasized) {
      shape(context, inset, gold, radiusDp = 10)
    } else {
      panelBackground(context, insetPanel = true)
    }
    setPadding(context.dp(14), context.dp(10), context.dp(14), context.dp(10))
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { topMargin = context.dp(12) }
    addView(label(context, title.uppercase(java.util.Locale.ROOT), 18, heading = true).apply {
      setTextColor(textMuted)
      letterSpacing = 0.08f
    })
    content()
  }

  fun label(
    context: Context,
    content: String,
    size: Int,
    heading: Boolean,
  ): TextView = TextView(context).apply {
    val role = AndroidWrenSigningPresentationPolicy.labelRole(size, heading)
    text = content
    textSize = when (role) {
      AndroidWrenSigningTextRole.TITLE -> 19f
      AndroidWrenSigningTextRole.SECTION -> 11f
      AndroidWrenSigningTextRole.FACT_LABEL -> 12f
      else -> minOf(size.toFloat(), 13f)
    }
    setTextColor(
      when (role) {
        AndroidWrenSigningTextRole.FACT_LABEL -> textMuted
        AndroidWrenSigningTextRole.BODY -> textSecondary
        else -> textPrimary
      },
    )
    typeface = when (role) {
      AndroidWrenSigningTextRole.TITLE -> uiMediumTypeface(context)
      AndroidWrenSigningTextRole.SECTION,
      AndroidWrenSigningTextRole.FACT_LABEL -> monoTypeface(context)
      else -> uiTypeface(context)
    }
    setLineSpacing(0f, 1.08f)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
    ViewCompat.setAccessibilityHeading(this, heading)
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply {
      topMargin = if (role == AndroidWrenSigningTextRole.TITLE) 0 else context.dp(8)
      bottomMargin = context.dp(
        when (role) {
          AndroidWrenSigningTextRole.TITLE -> 6
          AndroidWrenSigningTextRole.SECTION -> 6
          AndroidWrenSigningTextRole.FACT_LABEL -> 4
          else -> 6
        },
      )
    }
  }

  fun value(
    context: Context,
    content: String,
    monospace: Boolean = false,
    strong: Boolean = false,
  ): TextView = label(context, content, if (strong) 19 else 16, heading = false).apply {
    when (AndroidWrenSigningPresentationPolicy.valueRole(monospace, strong)) {
      AndroidWrenSigningTextRole.PRIMARY_FACT -> {
        setTextColor(textPrimary)
        textSize = 18f
        typeface = uiMediumTypeface(context)
      }
      AndroidWrenSigningTextRole.TECHNICAL -> {
        setTextColor(textSecondary)
        typeface = monoTypeface(context)
      }
      else -> {
        setTextColor(textSecondary)
        typeface = uiTypeface(context)
      }
    }
    setHorizontallyScrolling(false)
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
    setTextIsSelectable(false)
    isLongClickable = false
  }

  /** Compact fact geometry shared by every native review. */
  fun fact(
    context: Context,
    heading: String,
    content: String,
    monospace: Boolean = false,
    strong: Boolean = false,
    addressSafety: AndroidAddressSafetyHints = emptyMap(),
  ): View {
    val matches = if (addressSafety.isNotEmpty() && content.length == 42) addressSafety[content.lowercase()] else null
    val stacked = context.resources.configuration.fontScale >= 1.35f || content.length > 22
    val headingView = label(context, heading, 13, heading = true).apply {
      ViewCompat.setAccessibilityHeading(this, false)
      layoutParams = if (stacked) {
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        )
      } else {
        LinearLayout.LayoutParams(
          0,
          LinearLayout.LayoutParams.WRAP_CONTENT,
          1f,
        )
      }
    }
    val contentView = value(context, content, monospace, strong).apply {
      if (!matches.isNullOrEmpty()) {
        text = SpannableString(content).apply {
          for (position in matches) {
            val offset = position + 2
            setSpan(ForegroundColorSpan(goldEdge), offset, offset + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSpan(StyleSpan(Typeface.BOLD), offset, offset + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
          }
        }
      }
      textAlignment = if (stacked) View.TEXT_ALIGNMENT_VIEW_START else View.TEXT_ALIGNMENT_VIEW_END
      layoutParams = if (stacked) {
        LinearLayout.LayoutParams(
          LinearLayout.LayoutParams.MATCH_PARENT,
          LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { topMargin = context.dp(4) }
      } else {
        LinearLayout.LayoutParams(
          0,
          LinearLayout.LayoutParams.WRAP_CONTENT,
          1.35f,
        ).apply { marginStart = context.dp(12) }
      }
    }
    val row = LinearLayout(context).apply {
      orientation = if (stacked) LinearLayout.VERTICAL else LinearLayout.HORIZONTAL
      gravity = Gravity.TOP
      minimumHeight = context.dp(56)
      setPadding(0, context.dp(8), 0, context.dp(8))
      addView(headingView)
      addView(contentView)
    }
    if (matches == null) return row
    return vertical(context).apply {
      addView(row)
      if (matches.isEmpty()) {
        addView(contextLine(context, "Previously submitted to this address."))
      } else {
        addView(riskNotice(context, listOf(
          "Possible address poisoning. Highlighted characters match a destination you used before. Verify the full address.",
        )))
      }
    }
  }

  /** Flat consequence hierarchy; only the pinned actions are raised. */
  fun transferHero(
    context: Context,
    amount: String,
    network: String,
    supportingText: String? = null,
  ): View = vertical(context).apply {
    setPadding(0, context.dp(8), 0, context.dp(10))
    addView(value(context, amount, monospace = true, strong = true).apply {
      textSize = 26f
      typeface = uiMediumTypeface(context)
      layoutParams = LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT,
        LinearLayout.LayoutParams.WRAP_CONTENT,
      ).apply { bottomMargin = context.dp(2) }
    })
    addView(TextView(context).apply {
      text = network
      setTextColor(textMuted)
      textSize = 13f
      typeface = uiMediumTypeface(context)
      letterSpacing = 0.04f
      importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
    })
    supportingText?.let { addView(contextLine(context, it)) }
  }

  /** Compact normal-context fact, never styled like a warning. */
  fun contextLine(context: Context, content: String): TextView = TextView(context).apply {
    text = content
    setTextColor(textSecondary)
    textSize = 13f
    typeface = uiTypeface(context)
    setLineSpacing(0f, 1.1f)
    importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_YES
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply {
      topMargin = context.dp(6)
      bottomMargin = context.dp(4)
    }
  }

  fun button(
    context: Context,
    content: String,
    secondary: Boolean = false,
    destructive: Boolean = false,
    action: () -> Unit,
  ): Button = ActionButton(context).apply {
    text = content
    isAllCaps = false
    minHeight = context.dp(48)
    minimumHeight = context.dp(48)
    minimumWidth = 0
    typeface = requireNotNull(ResourcesCompat.getFont(context, R.font.wren_semibold))
    textSize = 14f
    includeFontPadding = false
    letterSpacing = 0f
    gravity = Gravity.CENTER
    textAlignment = View.TEXT_ALIGNMENT_CENTER
    val lineHeightPx = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 19f, resources.displayMetrics)
    TextViewCompat.setLineHeight(this, lineHeightPx.roundToInt())
    setPadding(context.dp(16), context.dp(12), context.dp(16), context.dp(12))
    backgroundTintList = null
    background = buttonBackground(context, secondary, destructive)
    stateListAnimator = null
    elevation = context.dp(ACTION_ELEVATION_DP).toFloat()
    setTextColor(
      ColorStateList(
        arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
        intArrayOf(textDisabled, if (secondary) textPrimary else textInverse),
      ),
    )
    setOnTouchListener { view, event ->
      if (!view.isEnabled) return@setOnTouchListener false
      when (event.actionMasked) {
        MotionEvent.ACTION_DOWN -> {
          view.animate().cancel()
          view.elevation = 0f
          if (motionEnabled(context)) {
            view.animate()
              .translationY(context.dp(2).toFloat())
              .setDuration(AndroidWrenSigningPresentationPolicy.TACTILE_MOTION_MILLIS)
              .start()
          }
        }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
          view.animate().cancel()
          view.elevation = context.dp(ACTION_ELEVATION_DP).toFloat()
          if (motionEnabled(context)) {
            view.animate()
              .translationY(0f)
              .setDuration(AndroidWrenSigningPresentationPolicy.TACTILE_MOTION_MILLIS)
              .start()
          } else {
            view.translationY = 0f
          }
        }
      }
      false
    }
    setOnClickListener {
      if (!secondary) {
        performHapticFeedback(
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.CONFIRM
          } else {
            HapticFeedbackConstants.VIRTUAL_KEY
          },
        )
      }
      action()
    }
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = context.dp(8) }
  }

  private class ActionButton(context: Context) : Button(context) {
    private val lineBounds = Rect()

    override fun onDraw(canvas: Canvas) {
      val saved = canvas.save()
      canvas.translate(0f, labelCenterOffset())
      super.onDraw(canvas)
      canvas.restoreToCount(saved)
    }

    /** Center the visible lettering within the button, including wrapped labels. */
    private fun labelCenterOffset(): Float {
      val textLayout = layout ?: return 0f
      val label = textLayout.text.toString()
      var top = Int.MAX_VALUE
      var bottom = Int.MIN_VALUE
      for (line in 0 until textLayout.lineCount) {
        textLayout.paint.getTextBounds(
          label,
          textLayout.getLineStart(line),
          textLayout.getLineVisibleEnd(line),
          lineBounds,
        )
        if (lineBounds.isEmpty) continue
        val lineBaseline = textLayout.getLineBaseline(line)
        top = minOf(top, lineBaseline + lineBounds.top)
        bottom = maxOf(bottom, lineBaseline + lineBounds.bottom)
      }
      if (top == Int.MAX_VALUE) return 0f
      return (height - top - bottom) / 2f - totalPaddingTop
    }
  }

  /** Flat in-review disclosure; it navigates within evidence and is not a commit action. */
  fun disclosure(
    context: Context,
    content: String,
    action: () -> Unit,
  ): Button = Button(context).apply {
    text = "$content  ›"
    isAllCaps = false
    minHeight = context.dp(48)
    minimumHeight = context.dp(48)
    minimumWidth = 0
    typeface = uiMediumTypeface(context)
    textSize = 14f
    gravity = Gravity.CENTER_VERTICAL or Gravity.START
    setPadding(0, context.dp(8), 0, context.dp(8))
    backgroundTintList = null
    background = null
    stateListAnimator = null
    elevation = 0f
    setTextColor(
      ColorStateList(
        arrayOf(intArrayOf(android.R.attr.state_pressed), intArrayOf()),
        intArrayOf(goldActive, gold),
      ),
    )
    setOnClickListener { action() }
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = context.dp(4) }
  }

  fun setActionEnabled(action: Button?, enabled: Boolean) {
    action ?: return
    action.isEnabled = enabled
    action.alpha = if (enabled) 1f else 0.42f
    action.elevation = if (enabled) action.context.dp(ACTION_ELEVATION_DP).toFloat() else 0f
    if (!enabled) action.translationY = 0f
  }

  fun acknowledgment(
    context: Context,
    content: String,
    accessibilityContent: String = content,
    changed: () -> Unit,
  ): CheckBox = CheckBox(context).apply {
    text = content
    contentDescription = accessibilityContent
    isChecked = false
    minHeight = context.dp(48)
    setTextColor(textPrimary)
    textSize = 16f
    typeface = uiTypeface(context)
    setPadding(context.dp(10), context.dp(8), context.dp(10), context.dp(8))
    background = panelBackground(context)
    CompoundButtonCompat.setButtonTintList(this, ColorStateList.valueOf(gold))
    setOnCheckedChangeListener { _, _ -> changed() }
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply { bottomMargin = context.dp(8) }
  }

  /** Visible, non-interactive review context. Authentication remains the commit action. */
  fun notice(
    context: Context,
    title: String,
    lines: List<String>,
  ): View = vertical(context).apply {
    require(lines.isNotEmpty())
    background = panelBackground(context, insetPanel = true)
    setPadding(context.dp(10), context.dp(8), context.dp(10), context.dp(4))
    addView(label(context, title, 13, heading = true).apply {
      ViewCompat.setAccessibilityHeading(this, false)
    })
    addView(value(context, lines.joinToString("\n") { "• $it" }))
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply {
      topMargin = context.dp(6)
      bottomMargin = context.dp(8)
    }
  }

  /** Visible exceptional risk without turning routine context into a bullet wall. */
  fun riskNotice(
    context: Context,
    lines: List<String>,
  ): View = vertical(context).apply {
    require(lines.isNotEmpty())
    background = panelBackground(context, insetPanel = true)
    setPadding(context.dp(10), context.dp(8), context.dp(10), context.dp(8))
    addView(label(context, "Check", 13, heading = true).apply {
      setTextColor(clay)
      ViewCompat.setAccessibilityHeading(this, false)
    })
    addView(value(context, lines.joinToString("\n")))
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      LinearLayout.LayoutParams.WRAP_CONTENT,
    ).apply {
      topMargin = context.dp(6)
      bottomMargin = context.dp(8)
    }
  }

  fun divider(context: Context): View = View(context).apply {
    setBackgroundColor(border)
    layoutParams = LinearLayout.LayoutParams(
      LinearLayout.LayoutParams.MATCH_PARENT,
      context.dp(1),
    ).apply {
      topMargin = context.dp(6)
      bottomMargin = context.dp(12)
    }
  }

  fun panelBackground(context: Context, insetPanel: Boolean = false): GradientDrawable =
    shape(
      context,
      if (insetPanel) inset else panel,
      border,
      radiusDp = 10,
    )

  private fun buttonBackground(
    context: Context,
    secondary: Boolean,
    destructive: Boolean,
  ): StateListDrawable = StateListDrawable().apply {
    val normal = when {
      secondary -> tactileShape(context, elevated, bevelLight, bevelDark, bevelDeep)
      destructive -> tactileShape(context, clay, clay, clayActive, bevelDeep)
      else -> tactileShape(context, gold, goldEdge, primaryBevelDark, primaryBevelDeep)
    }
    val pressed = when {
      secondary -> tactileShape(context, active, bevelDeep, bevelLight, bevelLight)
      destructive -> tactileShape(context, clayActive, bevelDeep, clay, clay)
      else -> tactileShape(context, goldActive, primaryBevelDeep, goldEdge, goldEdge)
    }
    addState(
      intArrayOf(-android.R.attr.state_enabled),
      shape(context, elevated, border, radiusDp = ACTION_RADIUS_DP),
    )
    addState(intArrayOf(android.R.attr.state_pressed), pressed)
    addState(intArrayOf(), normal)
  }

  private fun tactileShape(
    context: Context,
    face: Int,
    topLeftEdge: Int,
    rightEdge: Int,
    bottomEdge: Int,
  ): LayerDrawable {
    val edge = context.dp(1)
    return LayerDrawable(
      arrayOf(
        shape(context, bottomEdge, radiusDp = ACTION_RADIUS_DP),
        shape(context, rightEdge, radiusDp = ACTION_RADIUS_DP),
        shape(context, topLeftEdge, radiusDp = ACTION_RADIUS_DP),
        shape(context, face, radiusDp = ACTION_RADIUS_DP - 1),
      ),
    ).apply {
      setLayerInset(1, 0, 0, 0, edge)
      setLayerInset(2, 0, 0, edge, edge)
      setLayerInset(3, edge, edge, edge, edge)
    }
  }

  private fun shape(
    context: Context,
    color: Int,
    stroke: Int? = null,
    radiusDp: Int = 10,
  ): GradientDrawable = GradientDrawable().apply {
    setColor(color)
    cornerRadius = context.dp(radiusDp).toFloat()
    stroke?.let { setStroke(context.dp(1), it) }
  }

  private fun motionEnabled(context: Context): Boolean = try {
    Settings.Global.getFloat(
      context.contentResolver,
      Settings.Global.ANIMATOR_DURATION_SCALE,
      1f,
    ) > 0f
  } catch (_: RuntimeException) {
    false
  }

  @Suppress("DEPRECATION")
  private fun systemBarInsets(insets: WindowInsets): IntArray =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bars = insets.getInsets(WindowInsets.Type.systemBars())
      intArrayOf(bars.left, bars.top, bars.right, bars.bottom)
    } else {
      intArrayOf(
        insets.systemWindowInsetLeft,
        insets.systemWindowInsetTop,
        insets.systemWindowInsetRight,
        insets.systemWindowInsetBottom,
      )
    }

  private fun Context.dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()
}
