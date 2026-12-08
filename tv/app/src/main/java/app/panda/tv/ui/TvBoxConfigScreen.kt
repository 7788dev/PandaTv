package app.panda.tv.ui

import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import app.panda.tv.model.Copy
import app.panda.tv.tvbox.QrCodeRenderer
import app.panda.tv.tvbox.TvBoxLanServer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The TV only pairs a phone. All configuration is handled in the paired phone console. */
class TvBoxConfigScreen(ctx: Context, nav: Navigator) : Screen(ctx, nav) {
    override val chromeFocusKey = "tvbox"
    override val showTopBar = false
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val m = Theme.metrics(ctx)
    private val root = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundColor(Theme.INK_950)
        setPadding(m.pageH, m.safeV, m.pageH, m.safeV)
    }
    private val qrImage = ImageView(ctx).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        setBackgroundColor(Color.WHITE)
        setPadding(Theme.dp(ctx, 8), Theme.dp(ctx, 8), Theme.dp(ctx, 8), Theme.dp(ctx, 8))
        contentDescription = "手机管理配对二维码"
    }
    private val pairingStatus = Theme.label(ctx, Copy.Pairing.GENERATING, sp = 12f, color = Theme.PAPER_52, maxLines = 2).apply {
        gravity = Gravity.CENTER
        setPadding(0, Theme.dp(ctx, 12), 0, Theme.dp(ctx, 12))
    }
    private val refresh = Theme.pillButton(ctx, "刷新二维码", icon = TvIcon.REFRESH, padH = 16, padV = 9).apply {
        id = View.generateViewId()
        setOnClickListener { startPairing() }
    }
    private val back = Theme.pillButton(ctx, Copy.Action.BACK, icon = TvIcon.BACK, padH = 16, padV = 9).apply {
        id = View.generateViewId()
        setOnClickListener { nav.back() }
    }
    private var pairing: TvBoxLanServer.Pairing? = null
    private var pairingJob: Job? = null
    override val view: View get() = root

    init {
        val header = LinearLayout(ctx).apply { gravity = Gravity.CENTER_VERTICAL }
        header.addView(Theme.label(ctx, "线路与直播", sp = 21f, bold = true), LinearLayout.LayoutParams(0, -2, 1f))
        header.addView(back)
        root.addView(header)
        val center = LinearLayout(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Theme.dp(ctx, 36), 0, Theme.dp(ctx, 36), 0)
        }
        val instructions = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            addView(Theme.label(ctx, "用手机管理", sp = 30f, bold = true))
            addView(Theme.label(ctx, "扫码添加和管理线路、直播源", sp = 16f, color = Theme.PAPER_70).apply {
                setPadding(0, Theme.dp(ctx, 14), 0, 0)
            })
            addView(Theme.label(ctx, "手机与电视连接同一 Wi-Fi", sp = 13f, color = Theme.PAPER_52).apply {
                setPadding(0, Theme.dp(ctx, 10), 0, 0)
            })
        }
        center.addView(instructions, LinearLayout.LayoutParams(0, -2, 1f))
        val qrColumn = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            addView(qrImage, LinearLayout.LayoutParams(Theme.dp(ctx, 214), Theme.dp(ctx, 214)))
            addView(pairingStatus, LinearLayout.LayoutParams(-1, -2))
            addView(refresh)
        }
        center.addView(qrColumn, LinearLayout.LayoutParams(Theme.dp(ctx, 250), -2).apply { leftMargin = Theme.dp(ctx, 36) })
        root.addView(center, LinearLayout.LayoutParams(-1, 0, 1f))
        back.nextFocusDownId = refresh.id
        refresh.nextFocusUpId = back.id
        refresh.nextFocusLeftId = back.id
        back.nextFocusRightId = refresh.id
        refresh.nextFocusDownId = refresh.id
        refresh.nextFocusRightId = refresh.id
        back.nextFocusUpId = back.id
        back.nextFocusLeftId = back.id
    }

    override fun saveRoute(): Bundle = Bundle().apply { putString("page", "tvbox") }

    override fun onShown() {
        startPairing()
        refresh.requestFocus()
    }

    override fun onHidden() = stopPairing()

    override fun onDestroy() {
        stopPairing()
        scope.cancel()
    }

    private fun startPairing() {
        stopPairing()
        pairingStatus.text = Copy.Pairing.GENERATING
        val session = runCatching { nav.app.tvBox.startPairing() }.getOrElse {
            pairingStatus.text = Copy.Pairing.NETWORK_REQUIRED
            return
        }
        pairing = session
        pairingJob = scope.launch {
            val bitmap = withContext(Dispatchers.Default) { QrCodeRenderer.render(session.url, 480) }
            if (pairing !== session) return@launch
            qrImage.setImageBitmap(bitmap)
            pairingStatus.text = Copy.Pairing.READY
            delay(session.lifetimeMs)
            qrImage.setImageDrawable(null)
            pairingStatus.text = Copy.Pairing.EXPIRED
        }
    }

    private fun stopPairing() {
        pairingJob?.cancel()
        pairing?.let(nav.app.tvBox::closePairing)
        pairing = null
        qrImage.setImageDrawable(null)
    }
}
