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
import app.panda.tv.tvbox.QrCodeRenderer
import app.panda.tv.tvbox.TvBoxRouteEntry
import app.panda.tv.tvbox.TvBoxStoreState
import app.panda.tv.tvbox.TvBoxSubRoute
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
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
    private lateinit var addBtn: LinearLayout

    override val view: View get() = root

    init {
        Theme.configureScrollView(ctx, leftScroll)
        buildLayout()
        unsubscribeStore = nav.app.tvBox.routeStore.subscribe { state ->
            root.post { renderRoutes(state) }
        }
    }

    override fun saveRoute(): Bundle = Bundle().apply { putString("page", "tvbox") }

    override fun onShown() {
        renderRoutes(nav.app.tvBox.routeStore.get())
        startLanPushServer()
    }

    override fun onDestroy() {
        unsubscribeStore?.invoke()
        unsubscribeStore = null
        scope.cancel()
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
        val cloudBtn = Theme.pillButton(ctx, "网盘登录管理", icon = TvIcon.SETTINGS, padH = 16, padV = 9, sp = 13.5f).apply {
            setOnClickListener { nav.openCloudDrives() }
        }
        actionsRow.addView(addBtn)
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
                "手机与电视连接同一 WiFi，微信或浏览器扫码即可推送 TVBox 仓库地址（如 wex.json / facat.json / 多仓）与网盘凭证。",
                sp = 12f,
                color = Theme.PAPER_70,
                maxLines = 5,
            ).apply { gravity = Gravity.CENTER },
        )

        mainRow.addView(leftScroll, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
        mainRow.addView(qrCard)
        root.addView(mainRow, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        addBtn.post { addBtn.requestFocus() }
    }

    private fun startLanPushServer() {
        scope.launch {
            val url = withContext(Dispatchers.IO) { nav.app.tvBox.ensureLanServerStarted() }
            pushUrlTv.text = url
            val bmp = withContext(Dispatchers.Default) { QrCodeRenderer.render(url, 360) }
            if (bmp != null) qrImage.setImageBitmap(bmp)
        }
    }

    private fun renderRoutes(state: TvBoxStoreState) {
        routesBox.removeAllViews()
        val active = state.activeRoute()
        val builtInCount = nav.app.sourceRules.sources.count { it.enabled }
        activeInfoTv.text = if (active == null) {
            "当前使用：内置默认线路（$builtInCount 条片源）· 首页、分类、搜索点片直接播放；配置自定义线路后将自动替换内置线路。"
        } else {
            val subInfo = if (active.isMultiRepo) "多仓 · ${active.subRoutes.size} 条子线路" else "共 ${active.siteCount} 个站点"
            "当前使用：${active.name}（$subInfo）· 已替换内置线路，返回首页或分类点片即走此自定义线路播放。"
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
                    "不配置也可直接使用上方内置线路；如需替换为自己的 TVBox 仓库，点击「手动添加线路」或扫描右侧二维码推送。",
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
        infoCol.addView(Theme.label(ctx, "开箱即用 · $builtInCount 条内置高速线路（未启用自定义线路时默认使用）", sp = 12f, color = Theme.PAPER_70, maxLines = 2))
        card.addView(infoCol)

        if (!isActive) {
            val switchBtn = Theme.pillButton(ctx, "切回内置", primary = true, padH = 12, padV = 6, sp = 12.5f).apply {
                setOnClickListener {
                    nav.app.tvBox.useBuiltInRoutes()
                    nav.toast("已切回内置默认线路")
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

        val delBtn = Theme.pillButton(ctx, "删除", danger = true, padH = 12, padV = 6, sp = 12.5f).apply {
            setOnClickListener {
                nav.confirm("删除线路「${route.name}」？", "删除", destructive = true) {
                    nav.app.tvBox.deleteRoute(route.id)
                    nav.toast("已删除线路")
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
            textSize = 14f
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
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
                        val saved = nav.app.tvBox.importRoute(name, url)
                        nav.toast("已导入「${saved.name}」（${if (saved.isMultiRepo) "${saved.subRoutes.size} 条子线路" else "${saved.siteCount} 个站点"}）")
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

    private fun closeDialog() {
        val overlay = dialogOverlay ?: return
        dialogOverlay = null
        mainRow.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
        root.removeView(overlay)
        addBtn.requestFocus()
    }
}
