package app.panda.tv.ui

import android.content.Context
import android.graphics.Color
import android.view.View
import android.widget.FrameLayout

internal fun playerFrame(
    ctx: Context,
    header: View,
    osd: View,
    notice: View? = null,
): FrameLayout = object : FrameLayout(ctx) {
    private val gap = Theme.dp(ctx, 8)

    init {
        setBackgroundColor(Color.BLACK)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        super.onLayout(changed, left, top, right, bottom)
        var nextTop = header.bottom - header.paddingBottom + gap
        if (notice != null && notice.visibility == View.VISIBLE) {
            notice.offsetTopAndBottom((nextTop - notice.top).coerceAtLeast(0))
            nextTop = notice.bottom + gap
        }
        if (osd.visibility == View.VISIBLE) {
            osd.offsetTopAndBottom((nextTop - osd.top).coerceAtLeast(0))
        }
    }
}
