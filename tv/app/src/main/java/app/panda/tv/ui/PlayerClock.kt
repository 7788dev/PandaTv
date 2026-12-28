package app.panda.tv.ui

import android.graphics.Color
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextClock
import app.panda.tv.model.FullscreenClock

/** TextClock follows local time changes without a playback timer. */
internal fun attachPlayerClock(root: FrameLayout, header: LinearLayout, mode: FullscreenClock) {
    if (mode == FullscreenClock.OFF) return
    val ctx = root.context
    val clock = TextClock(ctx).apply {
        format12Hour = "HH:mm"
        format24Hour = "HH:mm"
        gravity = Gravity.CENTER_VERTICAL
        Theme.applyTypeface(this, true)
        setTextSize(TypedValue.COMPLEX_UNIT_PX, Theme.textPx(ctx, 19f))
        setTextColor(Color.WHITE)
        setShadowLayer(Theme.dp(ctx, 4).toFloat(), 0f, 1f, Color.BLACK)
        fontFeatureSettings = "tnum"
        isFocusable = false
    }
    val gap = Theme.dp(ctx, 18)
    if (mode == FullscreenClock.CONTROLS) {
        header.addView(clock, LinearLayout.LayoutParams(WRAP_CONTENT, WRAP_CONTENT).apply { leftMargin = gap })
    } else {
        // Place the persistent clock outside the fading controls, behind any side panels.
        root.addView(clock, FrameLayout.LayoutParams(WRAP_CONTENT, Theme.sp(ctx, 46f), Gravity.TOP or Gravity.RIGHT).apply {
            topMargin = header.paddingTop
            rightMargin = header.paddingRight
        })
        header.setPadding(header.paddingLeft, header.paddingTop, header.paddingRight + Theme.sp(ctx, 60f) + gap, header.paddingBottom)
    }
}
