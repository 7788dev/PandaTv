package app.panda.tv.ui

import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.text.InputType
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import app.panda.tv.model.Copy
import app.panda.tv.tvbox.LiveSourceEntry
import app.panda.tv.tvbox.LiveSourceState
import app.panda.tv.tvbox.QrCodeRenderer
import app.panda.tv.tvbox.SpiderJarSpec
import app.panda.tv.tvbox.TvBoxConfig
import app.panda.tv.tvbox.TvBoxRouteEntry
import app.panda.tv.tvbox.TvBoxLanServer
import app.panda.tv.tvbox.TvBoxStoreState
import app.panda.tv.tvbox.TvBoxSubRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Custom TVBox route manager + Same-WiFi QR Code Push Config console.
 */
class TvBoxConfigScreen(ctx: Context, nav: Navigator) : Screen(ctx, nav) {
    override val chromeFocusKey = "tvbox"
    override val activeTab: String? = null

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val m = Theme.metrics(ctx)
    private val root = FrameLayout(ctx).apply {
        setBackgroundColor(Theme.INK_950)
    }
    private val mainRow = LinearLayout(ctx).apply {
        orientation = LinearLayout.HORIZONTAL
        clipChildren = false
        clipToPadding = false
        setPadding(m.pageH, Theme.dp(ctx, 16), m.pageH, Theme.dp(ctx, 24))
    }
    private val leftScroll = Theme.focusScrollView(ctx).apply {
        isFocusable = false
        isVerticalScrollBarEnabled = false
        clipChildren = false
        clipToPadding = false
    }
    private val leftCol = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        clipChildren = false
        clipToPadding = false
        setPadding(Theme.dp(ctx, 4), Theme.dp(ctx, 4), Theme.dp(ctx, 18), Theme.dp(ctx, 24))
    }
    private val routesBox = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        clipChildren = false
        clipToPadding = false
    }
    private val liveBox = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        clipChildren = false
        clipToPadding = false
    }
    private val liveInfoTv = Theme.label(ctx, "", sp = 12.5f, color = Theme.PAPER_52, maxLines = 2)
    private val qrImage = ImageView(ctx).apply {
        scaleType = ImageView.ScaleType.FIT_CENTER
        setBackgroundColor(Color.WHITE)
        val p = Theme.dp(ctx, 8)
        setPadding(p, p, p, p)
    }
    private val pushUrlTv = Theme.label(ctx, "正在启动局域网推送服务…", sp = 13f, color = Theme.BAMBOO_400, bold = true, maxLines = 2)
    private val activeInfoTv = Theme.label(ctx, "", sp = 13f, color = Theme.PAPER_70, maxLines = 2)
    private var dialogOverlay: View? = null
    private var unsubscribeStore: (() -> Unit)? = null
    private var unsubscribeLive: (() -> Unit)? = null
    private var pairing: TvBoxLanServer.Pairing? = null
    private var pairingJob: Job? = null
    private var pluginJob: Job? = null
    private lateinit var addBtn: LinearLayout
    private lateinit var addLiveBtn: LinearLayout

    override val view: View get() = root

    init {
        Theme.configureScrollView(ctx, leftScroll)
        buildLayout()
        unsubscribeStore = nav.app.tvBox.routeStore.subscribe { state ->
            root.post { renderRoutes(state) }
        }
        unsubscribeLive = nav.app.tvBox.liveStore.subscribe { state ->
            root.post { renderLiveSources(state) }
        }
    }

    override fun saveRoute(): Bundle = Bundle().apply { putString("page", "tvbox") }

    override fun onShown() {
        renderRoutes(nav.app.tvBox.routeStore.get())
        renderLiveSources(nav.app.tvBox.liveStore.get())
        startLanPushServer()
    }

    override fun onDestroy() {
        onHidden()
        unsubscribeStore?.invoke()
        unsubscribeStore = null
        unsubscribeLive?.invoke()
        unsubscribeLive = null
        scope.cancel()
    }

    override fun onHidden() {
        pluginJob?.cancel()
        pluginJob = null
        stopLanPairing()
    }

    private fun stopLanPairing() {
        pairingJob?.cancel()
        pairingJob = null
        pairing?.let(nav.app.tvBox::closePairing)
        pairing = null
        qrImage.setImageDrawable(null)
    }

    override fun onBackPressed(): Boolean {
        if (dialogOverlay != null) {
            closeDialog()
            return true
        }
        return false
    }

    private fun buildLayout() {
        val leftHeader = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 8)
            }
        }
        leftHeader.addView(
            Theme.label(ctx, "播放线路配置", sp = 22f, color = Theme.PAPER_100, bold = true),
            LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f),
        )
        val backBtn = Theme.pillButton(ctx, Copy.Action.BACK, icon = TvIcon.BACK, padH = 14, padV = 7, sp = 13f).apply {
            setOnKeyListener { _, keyCode, event ->
                if (event.action == KeyEvent.ACTION_DOWN && keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                    nav.focusTopBar()
                    true
                } else false
            }
            setOnClickListener { nav.back() }
        }
        leftHeader.addView(backBtn)
        leftCol.addView(leftHeader)

        activeInfoTv.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
            bottomMargin = Theme.dp(ctx, 14)
        }
        leftCol.addView(activeInfoTv)

        val actionsRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 18)
            }
        }
        addBtn = Theme.pillButton(ctx, "手动添加线路", primary = true, icon = TvIcon.LINE, padH = 16, padV = 9, sp = 13.5f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 10)
            }
            setOnClickListener { openAddRouteModal() }
        }
        addLiveBtn = Theme.pillButton(ctx, "添加直播源", icon = TvIcon.EPISODES, padH = 16, padV = 9, sp = 13.5f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 10)
            }
            setOnClickListener { openAddLiveModal() }
        }
        val cloudBtn = Theme.pillButton(ctx, "网盘登录管理", icon = TvIcon.SETTINGS, padH = 16, padV = 9, sp = 13.5f).apply {
            id = View.generateViewId()
            setOnClickListener { nav.openCloudDrives() }
        }
        actionsRow.addView(addBtn)
        actionsRow.addView(addLiveBtn)
        actionsRow.addView(cloudBtn)
        leftCol.addView(actionsRow)

        leftCol.addView(
            Theme.label(ctx, "播放线路（默认内置，启用自定义后自动替换）", sp = 13.5f, color = Theme.BAMBOO_400, bold = true).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = Theme.dp(ctx, 10)
                }
            }
        )
        leftCol.addView(routesBox)

        leftCol.addView(
            Theme.label(ctx, "直播源", sp = 13.5f, color = Theme.BAMBOO_400, bold = true).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    topMargin = Theme.dp(ctx, 18)
                    bottomMargin = Theme.dp(ctx, 8)
                }
            }
        )
        leftCol.addView(liveInfoTv.apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 10)
            }
        })
        leftCol.addView(liveBox)
        leftScroll.addView(leftCol, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        // Right column: Same-WiFi QR push card
        val qrCard = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(Theme.dp(ctx, 20), Theme.dp(ctx, 20), Theme.dp(ctx, 20), Theme.dp(ctx, 20))
            background = Theme.box(Theme.INK_900, Theme.LINE_2, radiusDp = 16, strokeDp = 1, ctx = ctx)
            val cardW = Theme.dp(ctx, 286)
            layoutParams = LinearLayout.LayoutParams(cardW, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                leftMargin = Theme.dp(ctx, 12)
                topMargin = Theme.dp(ctx, 6)
            }
        }
        qrCard.addView(
            Theme.label(ctx, "同 WiFi 扫码推送配置", sp = 16f, color = Theme.PAPER_100, bold = true).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = Theme.dp(ctx, 12)
                }
            }
        )
        val qrSize = Theme.dp(ctx, 186)
        qrCard.addView(
            qrImage,
            LinearLayout.LayoutParams(qrSize, qrSize).apply { bottomMargin = Theme.dp(ctx, 12) },
        )
        pushUrlTv.gravity = Gravity.CENTER
        qrCard.addView(
            pushUrlTv,
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 10)
            },
        )
        qrCard.addView(
            Theme.label(
                ctx,
                "手机与电视连接同一 WiFi。二维码 5 分钟内有效，离开页面后失效。",
                sp = 12f,
                color = Theme.PAPER_70,
                maxLines = 4,
            ).apply { gravity = Gravity.CENTER },
        )
        val refreshPairing = Theme.pillButton(ctx, "刷新配对二维码", padH = 12, padV = 7, sp = 12.5f).apply {
            id = View.generateViewId()
            nextFocusLeftId = cloudBtn.id
            setOnClickListener { startLanPushServer() }
        }
        cloudBtn.nextFocusRightId = refreshPairing.id
        qrCard.addView(refreshPairing)

        mainRow.addView(leftScroll, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        mainRow.addView(qrCard)
        root.addView(mainRow, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        addBtn.post { addBtn.requestFocus() }
    }

    private fun startLanPushServer() {
        stopLanPairing()
        val session = runCatching { nav.app.tvBox.startPairing() }.getOrElse {
            pushUrlTv.text = "局域网推送不可用，请检查电视网络"
            return
        }
        pairing = session
        pushUrlTv.text = "扫码配对"
        pairingJob = scope.launch {
            val bmp = withContext(Dispatchers.Default) { QrCodeRenderer.render(session.url, 360) }
            if (bmp != null) qrImage.setImageBitmap(bmp)
            delay(session.lifetimeMs)
            qrImage.setImageDrawable(null)
            pushUrlTv.text = "配对已过期，请刷新二维码"
        }
    }

    private fun renderLiveSources(state: LiveSourceState) {
        liveBox.removeAllViews()
        liveInfoTv.text = if (state.sources.isEmpty()) {
            "支持 M3U / TXT / TVBox"
        } else ""
        liveInfoTv.visibility = if (state.sources.isEmpty()) View.VISIBLE else View.GONE
        if (state.sources.isEmpty()) return
        for (source in state.sources) {
            liveBox.addView(buildLiveRow(source, source.id == state.activeSourceId))
        }
    }

    private fun buildLiveRow(source: LiveSourceEntry, isActive: Boolean): View {
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Theme.dp(ctx, 16), Theme.dp(ctx, 13), Theme.dp(ctx, 16), Theme.dp(ctx, 13))
            background = Theme.box(
                if (isActive) Theme.BAMBOO_SOFT else Theme.INK_900,
                if (isActive) Theme.BAMBOO_LINE else Theme.LINE,
                radiusDp = 14,
                ctx = ctx,
            )
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 10)
            }
        }
        val infoCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = Theme.dp(ctx, 12)
            }
        }
        infoCol.addView(Theme.label(ctx, if (isActive) "${source.name}  [当前使用]" else source.name, sp = 15f, color = if (isActive) Theme.BAMBOO_300 else Theme.PAPER_100, bold = true, maxLines = 1))
        infoCol.addView(Theme.label(ctx, "${source.url.ifBlank { "本地导入" }} · ${source.channelCount} 个频道 / ${source.groupCount} 个分组", sp = 12f, color = Theme.PAPER_70, maxLines = 2))
        card.addView(infoCol)

        val buttons = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
        }
        if (!isActive) {
            buttons.addView(Theme.pillButton(ctx, "启用", primary = true, padH = 12, padV = 6, sp = 12.5f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener {
                    nav.app.tvBox.liveStore.setActive(source.id)
                    nav.toast("已切换直播源")
                }
            })
        }
        buttons.addView(Theme.pillButton(ctx, "观看", padH = 12, padV = 6, sp = 12.5f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 8)
            }
            setOnClickListener { nav.openLive() }
        })
        buttons.addView(Theme.pillButton(ctx, "删除", danger = true, padH = 12, padV = 6, sp = 12.5f).apply {
            setOnClickListener {
                nav.confirm("删除直播源「${source.name}」？", "删除", destructive = true) {
                    nav.app.tvBox.deleteLiveSource(source.id)
                    nav.toast(Copy.Live.DELETED)
                }
            }
        })
        card.addView(buttons)
        return card
    }

    private fun renderRoutes(state: TvBoxStoreState) {
        routesBox.removeAllViews()
        val active = state.activeRoute()
        val builtInCount = nav.app.sourceRules.sources.count { it.enabled }
        activeInfoTv.text = if (active == null) {
            "当前使用：内置线路（$builtInCount 条片源）"
        } else {
            val subInfo = if (active.isMultiRepo) "多仓 · ${active.subRoutes.size} 条子线路" else "${active.siteCount} 个站点"
            "当前使用：${active.name}（$subInfo）"
        }

        routesBox.addView(buildBuiltInRow(isActive = active == null, builtInCount = builtInCount))

        if (state.routes.isEmpty()) {
            val hintCard = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(Theme.dp(ctx, 18), Theme.dp(ctx, 16), Theme.dp(ctx, 18), Theme.dp(ctx, 16))
                background = Theme.box(Theme.INK_900, Theme.LINE, radiusDp = 14, ctx = ctx)
            }
            hintCard.addView(Theme.label(ctx, "暂未添加自定义线路", sp = 14.5f, color = Theme.PAPER_100, bold = true))
            hintCard.addView(
                Theme.label(
                    ctx,
                    "不配置也可直接使用内置线路；如需替换，点击「手动添加线路」或扫码推送。",
                    sp = 12.5f,
                    color = Theme.PAPER_70,
                    maxLines = 3,
                ).apply {
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        topMargin = Theme.dp(ctx, 6)
                    }
                }
            )
            routesBox.addView(hintCard)
            return
        }

        for (route in state.routes) {
            val isActive = route.id == state.activeRouteId
            routesBox.addView(buildRouteRow(route, isActive))
        }
    }

    private fun buildBuiltInRow(isActive: Boolean, builtInCount: Int): View {
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Theme.dp(ctx, 16), Theme.dp(ctx, 14), Theme.dp(ctx, 16), Theme.dp(ctx, 14))
            background = Theme.box(
                if (isActive) Theme.BAMBOO_SOFT else Theme.INK_900,
                if (isActive) Theme.BAMBOO_LINE else Theme.LINE,
                radiusDp = 14,
                ctx = ctx,
            )
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 10)
            }
        }
        val infoCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = Theme.dp(ctx, 12)
            }
        }
        val titleText = if (isActive) "内置默认线路  [当前使用]" else "内置默认线路"
        infoCol.addView(Theme.label(ctx, titleText, sp = 15f, color = if (isActive) Theme.BAMBOO_300 else Theme.PAPER_100, bold = true, maxLines = 1))
        infoCol.addView(Theme.label(ctx, "内置 · $builtInCount 条片源", sp = 12f, color = Theme.PAPER_70, maxLines = 2))
        card.addView(infoCol)

        if (!isActive) {
            val switchBtn = Theme.pillButton(ctx, "切回内置", primary = true, padH = 12, padV = 6, sp = 12.5f).apply {
                setOnClickListener {
                    scope.launch {
                        val result = withContext(Dispatchers.IO) { runCatching { nav.app.tvBox.useBuiltInRoutes() } }
                        nav.toast(if (result.isSuccess) "已切回内置默认线路" else "无法切回内置线路，请重试")
                    }
                }
            }
            card.addView(switchBtn)
        }
        return card
    }

    private fun buildRouteRow(route: TvBoxRouteEntry, isActive: Boolean): View {
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Theme.dp(ctx, 16), Theme.dp(ctx, 14), Theme.dp(ctx, 16), Theme.dp(ctx, 14))
            background = Theme.box(
                if (isActive) Theme.BAMBOO_SOFT else Theme.INK_900,
                if (isActive) Theme.BAMBOO_LINE else Theme.LINE,
                radiusDp = 14,
                ctx = ctx,
            )
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 10)
            }
        }
        val infoCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                rightMargin = Theme.dp(ctx, 12)
            }
        }
        val titleText = if (isActive) "${route.name}  [当前使用]" else route.name
        infoCol.addView(Theme.label(ctx, titleText, sp = 15f, color = if (isActive) Theme.BAMBOO_300 else Theme.PAPER_100, bold = true, maxLines = 1))
        val meta = buildString {
            append(route.effectiveUrl().ifBlank { "本地推送 JSON" })
            append(" · ")
            if (route.isMultiRepo) append("多仓 ${route.subRoutes.size} 条")
            else append("${route.siteCount} 站点")
        }
        infoCol.addView(Theme.label(ctx, meta, sp = 12f, color = Theme.PAPER_70, maxLines = 2))
        card.addView(infoCol)

        val btnCol = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
        }
        if (!isActive) {
            val useBtn = Theme.pillButton(ctx, "启用", primary = true, padH = 12, padV = 6, sp = 12.5f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener { activateRoute(route.id, null) }
            }
            btnCol.addView(useBtn)
        }

        if (route.isMultiRepo && route.subRoutes.size > 1) {
            val subBtn = Theme.pillButton(ctx, "子仓", padH = 12, padV = 6, sp = 12.5f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener { openSubRoutePicker(route) }
            }
            btnCol.addView(subBtn)
        }

        btnCol.addView(Theme.pillButton(ctx, "插件", padH = 12, padV = 6, sp = 12.5f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 8)
            }
            setOnClickListener { openPlugins(route) }
        })

        val delBtn = Theme.pillButton(ctx, "删除", danger = true, padH = 12, padV = 6, sp = 12.5f).apply {
            setOnClickListener {
                nav.confirm("删除线路「${route.name}」？", "删除", destructive = true) {
                    scope.launch {
                        val result = withContext(Dispatchers.IO) { runCatching { nav.app.tvBox.deleteRoute(route.id) } }
                        nav.toast(if (result.isSuccess) "已删除线路" else "无法删除线路，请重试")
                    }
                }
            }
        }
        btnCol.addView(delBtn)
        card.addView(btnCol)
        return card
    }

    private fun activateRoute(routeId: String, subUrl: String?) {
        nav.toast("正在加载线路配置…")
        scope.launch {
            try {
                val cfg = nav.app.tvBox.selectRoute(routeId, subUrl)
                if (cfg != null) nav.toast("已启用线路（${cfg.sites.size} 个站点）")
                else nav.toast("线路加载失败，请检查网络或地址")
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                nav.toast("线路加载失败：${e.message ?: "请检查地址"}")
            }
        }
    }

    private fun openPlugins(route: TvBoxRouteEntry) {
        pluginJob?.cancel()
        pluginJob = scope.launch {
            try {
                val config = nav.app.tvBox.pluginConfig(route)
                if (config == null) nav.toast("该线路没有可授权的插件")
                else showPlugins(route, config)
            } catch (c: CancellationException) {
                throw c
            } catch (_: Exception) {
                nav.toast("无法加载插件配置，请检查线路")
            }
        }
    }

    private fun showPlugins(route: TvBoxRouteEntry, config: TvBoxConfig) {
        val runtime = nav.app.tvBox.runtime
        val plugins = runtime.pluginSpecs(config)
        if (plugins.isEmpty()) {
            nav.toast("该线路不需要 Android 插件")
            return
        }
        closeDialog()
        val scrim = FrameLayout(ctx).apply {
            setBackgroundColor(Theme.SCRIM)
            isClickable = true
        }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 24), Theme.dp(ctx, 20), Theme.dp(ctx, 24), Theme.dp(ctx, 20))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            layoutParams = FrameLayout.LayoutParams(minOf(Theme.dp(ctx, 640), m.innerW), (m.screenH * 0.72f).toInt(), Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, "TVBox 插件 · ${route.name}", sp = 17f, bold = true, maxLines = 1))
        val scroll = Theme.focusScrollView(ctx).apply { isFocusable = false }
        val list = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        for (spec in plugins) {
            val sharing = runtime.jarApproval(config.pluginScope, spec)
            val label = when (sharing) {
                true -> "已允许执行和访问网盘"
                false -> "已允许执行"
                null -> "待确认"
            }
            list.addView(Theme.label(ctx, "${pluginSource(spec)} · $label", sp = 13f, maxLines = 2))
            val actions = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL }
            actions.addView(Theme.pillButton(ctx, "检查并授权", padH = 12, padV = 6).apply {
                setOnClickListener { reviewPlugin(config, spec, shareCloud = false) }
            })
            if (sharing == false) {
                actions.addView(Theme.pillButton(ctx, "允许访问网盘", padH = 12, padV = 6).apply {
                    setOnClickListener { reviewPlugin(config, spec, shareCloud = true) }
                })
            }
            if (sharing != null) {
                actions.addView(Theme.pillButton(ctx, "撤销", padH = 12, padV = 6).apply {
                    setOnClickListener {
                        closeDialog()
                        nav.confirm("撤销此插件的执行和网盘访问授权？", "撤销") {
                            changePlugin { nav.app.tvBox.revokeJar(config.pluginScope, spec) }
                        }
                    }
                })
            }
            list.addView(actions)
        }
        scroll.addView(list)
        card.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        val close = Theme.pillButton(ctx, Copy.Action.CANCEL).apply { setOnClickListener { closeDialog() } }
        card.addView(close)
        scrim.addView(card)
        dialogOverlay = scrim
        mainRow.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        close.requestFocus()
    }

    private fun pluginSource(spec: SpiderJarSpec): String =
        runCatching { java.net.URI(spec.url).let { it.host.orEmpty() + it.path.orEmpty().takeLast(48) } }.getOrDefault("插件地址")

    private fun reviewPlugin(config: TvBoxConfig, spec: SpiderJarSpec, shareCloud: Boolean) {
        closeDialog()
        nav.toast("正在检查插件文件…")
        pluginJob?.cancel()
        pluginJob = scope.launch {
            try {
                val review = withContext(Dispatchers.IO) { nav.app.tvBox.runtime.reviewJar(config.pluginScope, spec) }
                val prompt = if (shareCloud) "允许此插件访问已登录的网盘？" else "仅在信任来源时运行此插件。"
                nav.confirm("$prompt\n${pluginSource(spec)}\nSHA-256 ${review.sha256.take(16)}", "确认授权") {
                    changePlugin { nav.app.tvBox.approveJar(review, shareCloud) }
                }
            } catch (c: CancellationException) {
                throw c
            } catch (error: Exception) {
                nav.toast(error.message?.takeIf { it.startsWith("插件") || it.startsWith("TVBox") } ?: "插件检查失败")
            }
        }
    }

    private fun changePlugin(change: suspend () -> Unit) {
        pluginJob?.cancel()
        pluginJob = scope.launch {
            try {
                change()
                nav.toast("已更新插件授权")
            } catch (c: CancellationException) {
                throw c
            } catch (_: Exception) {
                nav.toast("无法保存插件授权，请重试")
            }
        }
    }

    private fun openSubRoutePicker(route: TvBoxRouteEntry) {
        closeDialog()
        val scrim = FrameLayout(ctx).apply {
            setBackgroundColor(Theme.SCRIM)
            isClickable = true
        }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 24), Theme.dp(ctx, 20), Theme.dp(ctx, 24), Theme.dp(ctx, 20))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            val w = minOf(Theme.dp(ctx, 560), m.innerW)
            val h = minOf(Theme.dp(ctx, 420), (m.screenH * 0.78f).toInt())
            layoutParams = FrameLayout.LayoutParams(w, h, Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, "选择多仓子线路 — ${route.name}", sp = 17f, color = Theme.PAPER_100, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
        })
        val scroll = Theme.focusScrollView(ctx).apply { isFocusable = false }
        val list = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        var first: View? = null
        for (sr: TvBoxSubRoute in route.subRoutes) {
            val selected = sr.url == route.activeSubRouteUrl
            val btn = Theme.pillButton(ctx, if (selected) "✓ ${sr.name}" else sr.name, primary = selected, padH = 16, padV = 10, sp = 14f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener {
                    closeDialog()
                    activateRoute(route.id, sr.url)
                }
            }
            if (first == null) first = btn
            list.addView(btn)
        }
        scroll.addView(list)
        card.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        scrim.addView(card)
        dialogOverlay = scrim
        mainRow.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        first?.post { first.requestFocus() }
    }

    private fun openAddRouteModal() {
        closeDialog()
        val scrim = FrameLayout(ctx).apply {
            setBackgroundColor(Theme.SCRIM)
            isClickable = true
        }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 26), Theme.dp(ctx, 22), Theme.dp(ctx, 26), Theme.dp(ctx, 22))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            layoutParams = FrameLayout.LayoutParams(minOf(Theme.dp(ctx, 600), m.innerW), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, "添加 TVBox 仓库线路", sp = 18f, color = Theme.PAPER_100, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 14)
            }
        })

        fun inputField(hintText: String): EditText = EditText(ctx).apply {
            hint = hintText
            setTextColor(Theme.PAPER_100)
            setHintTextColor(Theme.PAPER_52)
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, 14f * Theme.unit(ctx))
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            Theme.applyTypeface(this)
            imeOptions = EditorInfo.IME_ACTION_DONE
            setPadding(Theme.dp(ctx, 14), Theme.dp(ctx, 10), Theme.dp(ctx, 14), Theme.dp(ctx, 10))
            background = Theme.focusBox(ctx, Theme.INK_900, Theme.INK_850, Theme.LINE_2, Theme.BAMBOO_400, radiusDp = 10)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
        }

        val nameInput = inputField("线路名称（可选，如：肥猫 / 王二小）")
        val urlInput = inputField("TVBox 线路 URL（https://...json）")
        card.addView(nameInput)
        card.addView(urlInput)

        val btnRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            clipChildren = false
        }
        val cancelBtn = Theme.pillButton(ctx, Copy.Action.CANCEL, padH = 16, padV = 8, sp = 13.5f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 10)
            }
            setOnClickListener { closeDialog() }
        }
        val saveBtn = Theme.pillButton(ctx, "导入并启用", primary = true, padH = 18, padV = 8, sp = 13.5f).apply {
            setOnClickListener {
                val url = urlInput.text.toString().trim()
                val name = nameInput.text.toString().trim()
                if (!url.startsWith("http://", true) && !url.startsWith("https://", true)) {
                    nav.toast("请输入有效的 http:// 或 https:// 线路地址")
                    return@setOnClickListener
                }
                closeDialog()
                nav.toast("正在解析 TVBox 线路…")
                scope.launch {
                    try {
                        val result = nav.app.tvBox.importRoute(name, url)
                        when {
                            result.hasRoute && result.hasLive -> nav.toast("已导入「${result.route?.name}」：${result.channelCount} 个直播频道")
                            result.hasLive -> nav.toast("已导入「${result.liveSource?.name}」：${result.channelCount} 个频道")
                            else -> {
                                val route = result.route
                                nav.toast("已导入「${route?.name}」（${if (route?.isMultiRepo == true) "${route.subRoutes.size} 条子线路" else "${route?.siteCount ?: 0} 个站点"}）")
                            }
                        }
                    } catch (c: CancellationException) {
                        throw c
                    } catch (e: Exception) {
                        nav.toast("导入失败：${e.message ?: "请检查网络或格式"}")
                    }
                }
            }
        }
        btnRow.addView(cancelBtn)
        btnRow.addView(saveBtn)
        card.addView(btnRow)
        scrim.addView(card)
        dialogOverlay = scrim
        mainRow.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        urlInput.post { urlInput.requestFocus() }
    }

    private fun openAddLiveModal() {
        closeDialog()
        val scrim = FrameLayout(ctx).apply {
            setBackgroundColor(Theme.SCRIM)
            isClickable = true
        }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 26), Theme.dp(ctx, 22), Theme.dp(ctx, 26), Theme.dp(ctx, 22))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            layoutParams = FrameLayout.LayoutParams(minOf(Theme.dp(ctx, 640), m.innerW), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, "添加直播源", sp = 18f, color = Theme.PAPER_100, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 6)
            }
        })
        card.addView(Theme.label(ctx, "支持 M3U / TXT / TVBox，导入后自动出现「直播」分类。", sp = 12f, color = Theme.PAPER_70, maxLines = 2).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
        })

        fun inputField(hintText: String, multiline: Boolean = false): EditText = EditText(ctx).apply {
            hint = hintText
            setTextColor(Theme.PAPER_100)
            setHintTextColor(Theme.PAPER_52)
            setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, 14f * Theme.unit(ctx))
            if (multiline) {
                isSingleLine = false
                minLines = 3
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE
            } else {
                isSingleLine = true
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            }
            imeOptions = EditorInfo.IME_ACTION_DONE
            Theme.applyTypeface(this)
            setPadding(Theme.dp(ctx, 14), Theme.dp(ctx, 10), Theme.dp(ctx, 14), Theme.dp(ctx, 10))
            background = Theme.focusBox(ctx, Theme.INK_900, Theme.INK_850, Theme.LINE_2, Theme.BAMBOO_400, radiusDp = 10)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
        }

        val nameInput = inputField("直播源名称（可选，如：央视频道 / 我的 IPTV）")
        val urlInput = inputField("直播源 URL（https://...m3u / .txt / tvbox.json）")
        val textInput = inputField("或粘贴 M3U / TXT / TVBox JSON 内容（可选）", multiline = true)
        card.addView(nameInput)
        card.addView(urlInput)
        card.addView(textInput)

        val btnRow = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END
            clipChildren = false
        }
        val cancelBtn = Theme.pillButton(ctx, Copy.Action.CANCEL, padH = 16, padV = 8, sp = 13.5f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 10)
            }
            setOnClickListener { closeDialog() }
        }
        val saveBtn = Theme.pillButton(ctx, "导入直播源", primary = true, padH = 18, padV = 8, sp = 13.5f).apply {
            setOnClickListener {
                val url = urlInput.text.toString().trim()
                val name = nameInput.text.toString().trim()
                val raw = textInput.text.toString().trim().takeIf { it.isNotEmpty() }
                if (url.isEmpty() && raw == null) {
                    nav.toast("请输入直播源地址或粘贴内容")
                    return@setOnClickListener
                }
                if (url.isNotEmpty() && !url.startsWith("http://", true) && !url.startsWith("https://", true)) {
                    nav.toast("请输入有效的 http:// 或 https:// 直播源地址")
                    return@setOnClickListener
                }
                closeDialog()
                nav.toast(Copy.Live.IMPORTING)
                scope.launch {
                    try {
                        val saved = nav.app.tvBox.importLive(name, url, raw)
                        nav.toast(Copy.fmt(Copy.Live.IMPORTED, "name" to saved.name, "channels" to saved.channelCount))
                    } catch (c: CancellationException) {
                        throw c
                    } catch (e: Exception) {
                        nav.toast(Copy.fmt(Copy.Live.IMPORT_FAILED, "message" to (e.message ?: "请检查网络或格式")))
                    }
                }
            }
        }
        btnRow.addView(cancelBtn)
        btnRow.addView(saveBtn)
        card.addView(btnRow)
        scrim.addView(card)
        dialogOverlay = scrim
        mainRow.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        urlInput.post { urlInput.requestFocus() }
    }

    private fun closeDialog() {
        val overlay = dialogOverlay ?: return
        dialogOverlay = null
        mainRow.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
        root.removeView(overlay)
        addBtn.requestFocus()
    }
}
