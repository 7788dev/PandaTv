package app.panda.tv.ui

import android.content.Context
import android.view.Gravity
import android.view.KeyEvent
import android.view.SurfaceView
import android.view.View
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.media3.common.VideoSize

/** Resize the video surface alone. Keep subtitles, danmu, and remote controls within the viewport. */
internal class PictureControl(
    private val root: FrameLayout,
    private val surface: SurfaceView,
    private var key: String,
) {
    private val ctx = root.context
    private val prefs = ctx.getSharedPreferences("picture-mode", Context.MODE_PRIVATE)
    private var saved = PictureMode.entries.find { it.name == prefs.getString(key, null) } ?: PictureMode.ORIGINAL
    private var preview = saved
    private var savedZoom = prefs.getInt("$key.zoom", 100).coerceIn(100, 150)
    private var zoom = savedZoom
    private val ratios = listOf("拉伸铺满", "16:9", "4:3")
    private var savedRatio = prefs.getInt("$key.ratio", 0).coerceIn(ratios.indices)
    private var ratio = savedRatio
    private var video: VideoSize? = null
    private var panel: View? = null
    private var onDismiss: (() -> Unit)? = null
    val isOpen get() = panel != null

    init {
        root.addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> resize() }
    }

    fun selectChannel(id: String) {
        if (key == id) return
        close()
        key = id
        saved = PictureMode.entries.find { it.name == prefs.getString(key, null) } ?: PictureMode.ORIGINAL
        savedZoom = prefs.getInt("$key.zoom", 100).coerceIn(100, 150)
        savedRatio = prefs.getInt("$key.ratio", 0).coerceIn(ratios.indices)
        preview = saved
        zoom = savedZoom
        ratio = savedRatio
        resize()
    }

    fun update(size: VideoSize?) {
        video = size
        resize()
    }

    private fun resize() {
        val size = video ?: return
        if (root.width <= 0 || root.height <= 0 || size.width <= 0 || size.height <= 0) return
        val (width, height) = preview.dimensions(root.width, root.height, size.width, size.height, size.pixelWidthHeightRatio, zoom, ratio)
        val params = surface.layoutParams as FrameLayout.LayoutParams
        if (params.width == width && params.height == height) return
        params.width = width
        params.height = height
        params.gravity = Gravity.CENTER
        surface.layoutParams = params
    }

    fun open(dismiss: () -> Unit) {
        if (isOpen) return
        onDismiss = dismiss
        val metrics = Theme.metrics(ctx)
        val hint = Theme.label(ctx, sp = 13f, color = Theme.PAPER_70)
        fun updateHint() {
            hint.text = when (preview) {
                PictureMode.ORIGINAL -> "确认应用 · 返回取消"
                PictureMode.CROP -> "左右缩放   $zoom%"
                PictureMode.FILL -> "左右切换   ${ratios[ratio]}"
            }
        }
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 18), Theme.dp(ctx, 20), Theme.dp(ctx, 18), Theme.dp(ctx, 20))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE, 18, ctx = ctx)
            addView(Theme.label(ctx, "画面比例", sp = 19f, bold = true), LinearLayout.LayoutParams(-1, -2).apply {
                leftMargin = Theme.dp(ctx, 10)
                bottomMargin = Theme.dp(ctx, 14)
            })
        }
        val options = PictureMode.entries.map { mode ->
            val icon = when (mode) {
                PictureMode.ORIGINAL -> TvIcon.FIT
                PictureMode.CROP -> TvIcon.CROP
                PictureMode.FILL -> TvIcon.STRETCH
            }
            LinearLayout(ctx).apply {
                isFocusable = true
                isFocusableInTouchMode = true
                gravity = Gravity.CENTER_VERTICAL
                setPadding(Theme.dp(ctx, 12), 0, Theme.dp(ctx, 12), 0)
                background = Theme.focusBox(ctx, 0, Theme.FILL_2, normalStroke = 0)
                isSelected = mode == saved
                val size = Theme.dp(ctx, 19)
                addView(TvIconView(ctx, icon), LinearLayout.LayoutParams(size, size))
                addView(Theme.label(ctx, mode.label, 15f), LinearLayout.LayoutParams(0, -2, 1f).apply {
                    leftMargin = Theme.dp(ctx, 10)
                })
                if (isSelected) addView(TvIconView(ctx, TvIcon.CHECK, Theme.BAMBOO_400), LinearLayout.LayoutParams(size, size))
                setOnFocusChangeListener { _, focused ->
                    if (focused) {
                        preview = mode
                        updateHint()
                        resize()
                    }
                }
                setOnClickListener {
                    saved = mode
                    if (mode == PictureMode.CROP) savedZoom = zoom
                    if (mode == PictureMode.FILL) savedRatio = ratio
                    prefs.edit().putString(key, mode.name).putInt("$key.zoom", savedZoom).putInt("$key.ratio", savedRatio).apply()
                    close()
                }
                setOnKeyListener { _, code, event ->
                    if (code == KeyEvent.KEYCODE_DPAD_LEFT || code == KeyEvent.KEYCODE_DPAD_RIGHT) {
                        if (event.action == KeyEvent.ACTION_DOWN) {
                            val step = if (code == KeyEvent.KEYCODE_DPAD_RIGHT) 1 else -1
                            if (mode == PictureMode.CROP) zoom = (zoom + step * 5).coerceIn(100, 150)
                            if (mode == PictureMode.FILL) ratio = (ratio + step + ratios.size) % ratios.size
                            updateHint()
                            resize()
                        }
                        true
                    } else (code == KeyEvent.KEYCODE_DPAD_UP && mode == PictureMode.entries.first()) ||
                        (code == KeyEvent.KEYCODE_DPAD_DOWN && mode == PictureMode.entries.last())
                }
                body.addView(this, LinearLayout.LayoutParams(-1, Theme.dp(ctx, 48)).apply { bottomMargin = Theme.dp(ctx, 5) })
            }
        }
        body.addView(hint, LinearLayout.LayoutParams(-1, -2).apply {
            topMargin = Theme.dp(ctx, 10)
            leftMargin = Theme.dp(ctx, 10)
        })
        panel = body
        root.addView(body, FrameLayout.LayoutParams(Theme.dp(ctx, 265), -2, Gravity.END or Gravity.CENTER_VERTICAL).apply {
            rightMargin = metrics.pageH
        })
        options[saved.ordinal].requestFocus()
    }

    fun close() {
        val drawer = panel ?: return
        panel = null
        root.removeView(drawer)
        preview = saved
        zoom = savedZoom
        ratio = savedRatio
        resize()
        val dismiss = onDismiss
        onDismiss = null
        dismiss?.invoke()
    }
}
