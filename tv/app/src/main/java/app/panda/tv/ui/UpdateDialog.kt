package app.panda.tv.ui

import android.app.Dialog
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import app.panda.tv.R
import app.panda.tv.data.TvRelease
import app.panda.tv.data.TvUpdates
import app.panda.tv.net.TransferProgress
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.util.Locale

class UpdateDialog(
    private val ctx: Context, private val scope: CoroutineScope, current: String, release: TvRelease,
    openPage: () -> Unit, private val install: (File) -> Unit,
) : Dialog(ctx) {
    private val asset = requireNotNull(release.asset)
    private val directory = File(ctx.cacheDir, "updates")
    private var task: Job? = null
    private var routeMenu: Dialog? = null
    private var selected = -1
    private var paused = false
    private var ready = false
    private var progress = TransferProgress("probing", 0)
    private val status = Theme.label(ctx, "", 14f, Theme.PAPER_100, bold = true)
    private val percent = Theme.label(ctx, "", 17f, Theme.BAMBOO_400, bold = true)
    private val detail = Theme.label(ctx, "", 12f, Theme.PAPER_70)
    private val rate = Theme.label(ctx, "", 12f, Theme.PAPER_70)
    private val fill = View(ctx).apply { background = Theme.box(Theme.BAMBOO_400, radiusDp = 4, ctx = ctx) }
    private val track = FrameLayout(ctx).apply {
        background = Theme.box(Theme.FILL_2, radiusDp = 4, ctx = ctx)
        addView(fill, 0, ViewGroup.LayoutParams.MATCH_PARENT)
    }
    private val title = ctx.getString(R.string.update_available, release.version)
    private val route = Theme.pillButton(ctx, name(selected), padH = 12).apply {
        minimumWidth = dp(104)
        addView(TvIconView(ctx, TvIcon.CHEVRON_RIGHT).apply { rotation = 90f },
            LinearLayout.LayoutParams(dp(14), dp(14)).apply { leftMargin = dp(6) })
    }
    private val routeHint = Theme.label(ctx, "短按切换 · 长按选线", 11.5f, Theme.PAPER_70).apply {
        gravity = Gravity.END
        setPadding(0, 0, dp(10), 0)
    }
    private val secondary = Theme.pillButton(ctx, "稍后", padH = 16)
    private val primary = Theme.pillButton(ctx, ctx.getString(R.string.update_download), primary = true, padH = 20)
    private val transfer = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }

    private fun dp(value: Int) = Theme.dp(ctx, value)
    private fun mb(value: Long) = String.format(Locale.ROOT, "%.1f MB", value / 1048576.0)
    private fun name(index: Int) = when (index) {
        -1 -> "自动选线"
        TvUpdates.downloadPrefixes.lastIndex -> "GitHub 直连"
        else -> "线路 ${index + 1}"
    }
    private fun label(button: LinearLayout, value: String) { (button.getChildAt(0) as TextView).text = value }
    private fun row() = LinearLayout(ctx).apply {
        gravity = Gravity.CENTER_VERTICAL
        clipChildren = false
        clipToPadding = false
    }
    private fun flexible() = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)

    init {
        requestWindowFeature(Window.FEATURE_NO_TITLE)
        window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        window?.setDimAmount(.68f)
        val panel = LinearLayout(ctx).apply {
            clipChildren = false
            clipToPadding = false
            orientation = LinearLayout.VERTICAL
            setPadding(dp(28), dp(24), dp(28), dp(22))
            background = Theme.box(Theme.INK_850, Theme.LINE_2, 20, ctx = ctx)
        }
        val header = row()
        header.addView(ImageView(ctx).apply { setImageResource(R.mipmap.ic_launcher) }, dp(44), dp(44))
        header.addView(LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(14), 0, 0, 0)
            addView(Theme.label(ctx, title, 20f, Theme.PAPER_50, bold = true))
            addView(Theme.label(ctx, "当前版本 $current    ·    Android TV    ·    ${mb(asset.size)}", 12f, Theme.PAPER_70))
        }, flexible())
        panel.addView(header)
        release.notes?.lines()?.forEachIndexed { index, line ->
            panel.addView(Theme.label(ctx, line, 13.5f, Theme.PAPER_70, maxLines = 1).apply {
                setPadding(0, dp(if (index == 0) 16 else 2), 0, 0)
            })
        }
        transfer.visibility = View.GONE
        transfer.setPadding(0, dp(18), 0, 0)
        transfer.addView(row().apply { addView(status, flexible()); addView(percent) })
        transfer.addView(track, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(6)).apply {
            setMargins(0, dp(9), 0, dp(8))
        })
        transfer.addView(row().apply { addView(detail, flexible()); addView(rate) })
        panel.addView(transfer)
        panel.addView(row().apply {
            setPadding(0, dp(14), 0, dp(12))
            addView(Theme.pillButton(ctx, ctx.getString(R.string.update_open_release), quiet = true, padH = 8).apply { setOnClickListener { openPage() } })
            addView(Theme.pillButton(ctx, "复制链接", quiet = true, padH = 10).apply {
                setOnClickListener {
                    val clipboard = ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                    clipboard.setPrimaryClip(ClipData.newPlainText(asset.name, TvUpdates.downloadPrefixes.getOrNull(selected).orEmpty() + asset.url))
                    Toast.makeText(ctx, "已复制下载链接", Toast.LENGTH_SHORT).show()
                }
            })
            addView(routeHint, flexible())
            addView(route)
        })
        panel.addView(View(ctx).apply { setBackgroundColor(Theme.LINE) }, ViewGroup.LayoutParams.MATCH_PARENT, 1)
        panel.addView(row().apply {
            setPadding(0, dp(16), 0, 0)
            addView(View(ctx), LinearLayout.LayoutParams(0, 1, 1f))
            addView(secondary)
            addView(primary, LinearLayout.LayoutParams(-2, -2).apply { leftMargin = dp(12) })
        })
        setContentView(panel)
        val width = dp(if (Theme.fontScale(ctx) > 1f) 576 else 474)
        window?.setLayout(minOf(Theme.metrics(ctx).innerW, width), ViewGroup.LayoutParams.WRAP_CONTENT)
        route.setOnClickListener {
            changeRoute(if (selected == TvUpdates.downloadPrefixes.lastIndex) -1 else selected + 1)
        }
        route.setOnLongClickListener {
            showRoutes()
            true
        }
        secondary.setOnClickListener {
            if (transfer.visibility == View.VISIBLE && !ready) {
                task?.cancel()
                scope.launch(Dispatchers.IO) { TvUpdates.discard(asset, directory) }
            }
            dismiss()
        }
        primary.setOnClickListener {
            if (task?.isActive == true) {
                task?.cancel()
                paused = true
                label(primary, "继续下载")
                render()
            } else start()
        }
        setOnDismissListener {
            routeMenu?.dismiss()
            task?.cancel()
        }
        setOnShowListener { primary.post { primary.requestFocus() } }
    }

    private fun changeRoute(index: Int) {
        if (index == selected || ready) return
        selected = index
        label(route, name(index))
        if (task?.isActive == true) {
            task?.cancel()
            start()
        }
    }

    private fun showRoutes() {
        if (ready || routeMenu != null) return
        val menu = Dialog(ctx)
        menu.requestWindowFeature(Window.FEATURE_NO_TITLE)
        menu.window?.setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
        menu.window?.setDimAmount(.48f)
        val list = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            background = Theme.box(Theme.INK_800, Theme.LINE_2, 16, ctx = ctx)
            setPadding(dp(10), dp(10), dp(10), dp(10))
            addView(Theme.label(ctx, "下载线路", 13f, Theme.PAPER_70).apply {
                setPadding(dp(14), dp(4), 0, dp(10))
            })
        }
        for (index in -1..TvUpdates.downloadPrefixes.lastIndex) {
            val checked = index == selected
            val item = row().apply {
                isFocusable = true
                isFocusableInTouchMode = true
                isSelected = checked
                background = Theme.focusBox(ctx, Color.TRANSPARENT,
                    focusedBg = if (checked) Theme.BAMBOO_SOFT else Theme.FILL,
                    normalStroke = 0, selectedStroke = 0)
                setPadding(dp(14), 0, dp(14), 0)
                addView(Theme.label(ctx, name(index), 15f,
                    if (checked) Theme.BAMBOO_300 else Theme.PAPER_100, bold = checked), flexible())
                if (checked) addView(TvIconView(ctx, TvIcon.CHECK, Theme.BAMBOO_400), dp(18), dp(18))
                setOnClickListener {
                    menu.dismiss()
                    changeRoute(index)
                }
            }
            list.addView(item, ViewGroup.LayoutParams.MATCH_PARENT, dp(42))
            if (checked) item.requestFocus()
        }
        menu.setContentView(list)
        menu.window?.setLayout(dp(232), ViewGroup.LayoutParams.WRAP_CONTENT)
        // The parent dialog retains view focus while the list owns the remote.
        val buttonBackground = route.background
        route.background = Theme.box(Theme.FILL, Theme.LINE, radiusDp = 999, ctx = ctx)
        menu.setOnDismissListener {
            routeMenu = null
            route.background = buttonBackground
            if (isShowing && !ready) route.requestFocus()
        }
        routeMenu = menu
        menu.show()
    }

    private fun render() {
        status.text = when {
            ready -> "下载完成"
            paused -> "已暂停"
            progress.phase == "verifying" -> "正在校验"
            progress.phase == "switching" -> "正在切换线路"
            progress.phase == "probing" -> "正在选择最快线路"
            else -> ctx.getString(R.string.update_downloading, name(progress.route))
        }
        percent.text = ctx.getString(R.string.update_percent, progress.transferred * 100 / asset.size)
        track.post {
            val width = (progress.transferred * track.width / asset.size).toInt()
            if (fill.layoutParams.width != width) fill.layoutParams = FrameLayout.LayoutParams(width, -1)
        }
        detail.text = ctx.getString(R.string.update_amount, mb(progress.transferred), mb(asset.size))
        val speed = progress.bytesPerSecond
        rate.text = if (paused || ready || speed == 0L) "" else {
            val seconds = (asset.size - progress.transferred + speed - 1) / speed
            val value = if (speed >= 1048576) mb(speed) else "${maxOf(1, speed / 1024)} KB"
            val eta = if (seconds > 60) "${(seconds + 59) / 60} 分钟" else "$seconds 秒"
            "$value/s    ·    约剩 $eta"
        }
    }

    private fun start() {
        paused = false
        if (!ready) {
            progress = TransferProgress("probing", progress.transferred)
            transfer.visibility = View.VISIBLE
            label(primary, "暂停下载")
            label(secondary, "取消")
            render()
        }
        task = scope.launch {
            try {
                val owner = coroutineContext[Job]
                val archive = withContext(Dispatchers.IO) {
                    TvUpdates.download(asset, directory, selected, progress = { value ->
                        status.post {
                            if (owner?.isActive == true && isShowing) {
                                progress = value
                                render()
                            }
                        }
                    })
                }
                if (!isShowing) return@launch
                ready = true
                progress = TransferProgress("verifying", asset.size)
                render()
                label(primary, "安装更新")
                label(secondary, "关闭")
                routeMenu?.dismiss()
                routeHint.visibility = View.GONE
                route.visibility = View.GONE
                install(archive)
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) {
                ready = false
                status.setText(R.string.update_download_failed)
                rate.text = ""
                label(primary, "重试")
            }
        }
    }
}
