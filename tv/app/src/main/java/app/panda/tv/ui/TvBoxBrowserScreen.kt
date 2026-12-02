package app.panda.tv.ui

import android.content.Context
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
import app.panda.tv.tvbox.TvBoxCategory
import app.panda.tv.tvbox.TvBoxConfig
import app.panda.tv.tvbox.TvBoxPlayLine
import app.panda.tv.tvbox.TvBoxSite
import app.panda.tv.tvbox.TvBoxSpiderRuntime
import app.panda.tv.tvbox.TvBoxVod
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * TVBox Source Browser & Search screen:
 * Lets TV users browse sites in any added TVBox repository (wex.json, facat.json, MacCMS, etc.),
 * switch categories, search titles, inspect video lines/episodes, and launch direct playback.
 */
class TvBoxBrowserScreen(ctx: Context, nav: Navigator, private val initialQuery: String? = null) : Screen(ctx, nav) {
    override val chromeFocusKey = "tvbox"
    override val activeTab: String? = null

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val m = Theme.metrics(ctx)
    private val root = FrameLayout(ctx).apply { setBackgroundColor(Theme.INK_950) }
    private val mainCol = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        clipChildren = false
        clipToPadding = false
        setPadding(m.pageH, Theme.dp(ctx, 14), m.pageH, Theme.dp(ctx, 18))
    }
    private val siteTitleTv = Theme.label(ctx, "正在加载 TVBox 线路…", sp = 18f, color = Theme.PAPER_100, bold = true, maxLines = 1)
    private val categoryBar = LinearLayout(ctx).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        clipChildren = false
    }
    private val gridScroll = Theme.focusScrollView(ctx).apply {
        isFocusable = false
        isVerticalScrollBarEnabled = false
    }
    private val gridContainer = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        clipChildren = false
        clipToPadding = false
        setPadding(0, Theme.dp(ctx, 8), 0, Theme.dp(ctx, 24))
    }
    private val statusTv = Theme.label(ctx, "", sp = 14f, color = Theme.PAPER_70, maxLines = 2)

    private var activeConfig: TvBoxConfig? = null
    private var activeSite: TvBoxSite? = null
    private var loadJob: Job? = null
    private var overlayView: View? = null
    private lateinit var sitePickerBtn: LinearLayout

    override val view: View get() = root

    init {
        Theme.configureScrollView(ctx, gridScroll)
        buildLayout()
    }

    override fun saveRoute(): Bundle = Bundle().apply { putString("page", "tvbox-browser") }

    override fun onShown() {
        if (activeConfig == null) loadActiveRoute()
    }

    override fun onDestroy() {
        loadJob?.cancel()
        scope.cancel()
    }

    override fun onBackPressed(): Boolean {
        if (overlayView != null) {
            closeOverlay()
            return true
        }
        return false
    }

    private fun buildLayout() {
        val header = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 10)
            }
        }
        header.addView(siteTitleTv, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
            rightMargin = Theme.dp(ctx, 10)
        })
        sitePickerBtn = Theme.pillButton(ctx, "切换站点", primary = true, icon = TvIcon.LINE, padH = 14, padV = 7, sp = 13f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 8)
            }
            setOnClickListener { openSitePicker() }
        }
        val searchBtn = Theme.pillButton(ctx, "站内搜索", icon = TvIcon.SEARCH, padH = 14, padV = 7, sp = 13f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 8)
            }
            setOnClickListener { openSearchModal() }
        }
        val configBtn = Theme.pillButton(ctx, "线路配置", icon = TvIcon.SETTINGS, padH = 14, padV = 7, sp = 13f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 8)
            }
            setOnClickListener { nav.openTvBoxConfig() }
        }
        val backBtn = Theme.pillButton(ctx, Copy.Action.BACK, icon = TvIcon.BACK, padH = 14, padV = 7, sp = 13f).apply {
            setOnKeyListener { _, keyCode, event ->
                if (event.action == KeyEvent.ACTION_DOWN && keyCode == KeyEvent.KEYCODE_DPAD_UP) {
                    nav.focusTopBar()
                    true
                } else false
            }
            setOnClickListener { nav.back() }
        }
        header.addView(sitePickerBtn)
        header.addView(searchBtn)
        header.addView(configBtn)
        header.addView(backBtn)
        mainCol.addView(header)

        val catScroll = android.widget.HorizontalScrollView(ctx).apply {
            isHorizontalScrollBarEnabled = false
            isFocusable = false
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 8)
            }
            addView(categoryBar)
        }
        mainCol.addView(catScroll)
        mainCol.addView(statusTv)

        gridScroll.addView(gridContainer, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        mainCol.addView(gridScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        root.addView(mainCol, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        sitePickerBtn.post { sitePickerBtn.requestFocus() }
    }

    private fun loadActiveRoute() {
        loadJob?.cancel()
        statusTv.text = "正在加载 TVBox 线路与 Spider 引擎…"
        loadJob = scope.launch {
            try {
                val cfg = nav.app.tvBox.loadActiveConfig()
                if (cfg == null || cfg.sites.isEmpty()) {
                    statusTv.text = "当前未配置有效站点，请先在「线路配置」中添加 TVBox 线路。"
                    return@launch
                }
                activeConfig = cfg
                val savedSiteKey = nav.app.tvBox.routeStore.get().activeSiteKey
                val initial = cfg.sites.firstOrNull { it.key == savedSiteKey }
                    ?: cfg.sites.firstOrNull { it.searchable }
                    ?: cfg.sites.first()
                selectSite(initial)
                if (!initialQuery.isNullOrBlank()) runSearch(initialQuery)
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                statusTv.text = "线路加载失败：${e.message ?: "请检查网络"}"
            }
        }
    }

    private fun selectSite(site: TvBoxSite) {
        activeSite = site
        nav.app.tvBox.routeStore.selectSite(site.key)
        siteTitleTv.text = "站点：${site.name}"
        categoryBar.removeAllViews()
        gridContainer.removeAllViews()
        statusTv.text = "正在加载「${site.name}」首页内容…"
        loadJob?.cancel()
        loadJob = scope.launch {
            try {
                val home = withContext(Dispatchers.IO) { nav.app.tvBox.runtime.home(site) }
                renderCategories(site, home.categories)
                if (home.items.isNotEmpty()) {
                    statusTv.text = ""
                    renderVodGrid(site, home.items)
                } else if (home.categories.isNotEmpty()) {
                    loadCategory(site, home.categories.first())
                } else {
                    statusTv.text = "该站点首页无列表数据，可点击「站内搜索」或切换其他站点。"
                }
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                statusTv.text = "站点「${site.name}」加载失败：${e.message ?: "可尝试切换其他站点"}"
            }
        }
    }

    private fun renderCategories(site: TvBoxSite, categories: List<TvBoxCategory>) {
        categoryBar.removeAllViews()
        for (cat in categories.take(18)) {
            val pill = Theme.pillButton(ctx, cat.name, padH = 12, padV = 6, sp = 12.5f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener { loadCategory(site, cat) }
            }
            categoryBar.addView(pill)
        }
    }

    private fun loadCategory(site: TvBoxSite, cat: TvBoxCategory) {
        statusTv.text = "正在加载「${cat.name}」…"
        gridContainer.removeAllViews()
        loadJob?.cancel()
        loadJob = scope.launch {
            try {
                val items = withContext(Dispatchers.IO) { nav.app.tvBox.runtime.category(site, cat.id, 1) }
                statusTv.text = if (items.isEmpty()) "分类「${cat.name}」暂无内容" else ""
                renderVodGrid(site, items)
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                statusTv.text = "加载失败：${e.message ?: "请重试"}"
            }
        }
    }

    private fun runSearch(keyword: String) {
        val cfg = activeConfig ?: return
        val sitesToSearch = buildList {
            activeSite?.takeIf { it.searchable }?.let { add(it) }
            for (s in cfg.sites) if (s.searchable && s.key != activeSite?.key && size < 4) add(s)
        }
        if (sitesToSearch.isEmpty()) {
            nav.toast("当前线路没有可搜索的站点")
            return
        }
        statusTv.text = "正在搜索「$keyword」…"
        gridContainer.removeAllViews()
        loadJob?.cancel()
        loadJob = scope.launch {
            val found = ArrayList<Pair<TvBoxSite, TvBoxVod>>()
            for (site in sitesToSearch) {
                val list = runCatching { withContext(Dispatchers.IO) { nav.app.tvBox.runtime.search(site, keyword) } }.getOrDefault(emptyList())
                for (vod in list.take(12)) found.add(site to vod)
                if (found.size >= 24) break
            }
            if (found.isEmpty()) {
                statusTv.text = "未搜到「$keyword」相关内容"
            } else {
                statusTv.text = "搜索「$keyword」找到 ${found.size} 条结果"
                renderMixedGrid(found)
            }
        }
    }

    private fun renderVodGrid(site: TvBoxSite, items: List<TvBoxVod>) {
        renderMixedGrid(items.map { site to it })
    }

    private fun renderMixedGrid(entries: List<Pair<TvBoxSite, TvBoxVod>>) {
        gridContainer.removeAllViews()
        val cols = 5
        val gap = Theme.dp(ctx, 12)
        val cardW = ((m.innerW - gap * (cols - 1)) / cols).coerceAtLeast(Theme.dp(ctx, 120))
        val imgH = (cardW * 1.35f).toInt()

        var rowLayout: LinearLayout? = null
        entries.forEachIndexed { idx, (site, vod) ->
            if (idx % cols == 0) {
                rowLayout = LinearLayout(ctx).apply {
                    orientation = LinearLayout.HORIZONTAL
                    clipChildren = false
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        bottomMargin = Theme.dp(ctx, 14)
                    }
                }
                gridContainer.addView(rowLayout)
            }
            val card = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL
                isFocusable = true
                isFocusableInTouchMode = true
                isClickable = true
                val pad = Theme.dp(ctx, 6)
                setPadding(pad, pad, pad, Theme.dp(ctx, 8))
                background = Theme.focusBox(ctx, Theme.INK_900, Theme.INK_850, Theme.LINE, Theme.BAMBOO_400, radiusDp = 12)
                layoutParams = LinearLayout.LayoutParams(cardW, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    if (idx % cols != cols - 1) rightMargin = gap
                }
                Theme.focusScale(this, 1.03f)
                setOnClickListener { openVodDetail(site, vod) }
            }
            val img = ImageView(ctx).apply {
                scaleType = ImageView.ScaleType.CENTER_CROP
                setBackgroundColor(Theme.INK_850)
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, imgH)
            }
            if (vod.pic.startsWith("http")) {
                nav.app.images.load(img, vod.pic, cardW, imgH)
            }
            card.addView(img)
            card.addView(
                Theme.label(ctx, vod.name, sp = 13.5f, color = Theme.PAPER_100, bold = true, maxLines = 1).apply {
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                        topMargin = Theme.dp(ctx, 6)
                    }
                }
            )
            val sub = vod.remarks.ifBlank { vod.year }.ifBlank { site.name }
            card.addView(Theme.label(ctx, sub, sp = 11.5f, color = Theme.PAPER_70, maxLines = 1))
            rowLayout?.addView(card)
        }
    }

    private fun openVodDetail(site: TvBoxSite, vod: TvBoxVod) {
        if (vod.tag.equals("action", ignoreCase = true) || vod.id.startsWith("{")) {
            scope.launch {
                val res = runCatching { withContext(Dispatchers.IO) { nav.app.tvBox.runtime.action(site, vod.id) } }.getOrDefault("")
                nav.toast(res.take(80).ifBlank { "已执行站点操作" })
            }
            return
        }
        nav.toast("正在获取「${vod.name}」选集…")
        scope.launch {
            val detail = runCatching {
                withContext(Dispatchers.IO) { nav.app.tvBox.runtime.detail(site, vod.id) }
            }.getOrNull() ?: vod
            val lines = TvBoxSpiderRuntime.parsePlayLines(detail.playFrom, detail.playUrl)
            if (lines.isEmpty()) {
                nav.toast("该条目暂无可播放线路")
                return@launch
            }
            showEpisodePickerModal(site, detail, lines)
        }
    }

    private fun showEpisodePickerModal(site: TvBoxSite, vod: TvBoxVod, lines: List<TvBoxPlayLine>) {
        closeOverlay()
        val scrim = FrameLayout(ctx).apply {
            setBackgroundColor(Theme.SCRIM)
            isClickable = true
        }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 24), Theme.dp(ctx, 20), Theme.dp(ctx, 24), Theme.dp(ctx, 20))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            val w = minOf(Theme.dp(ctx, 680), m.innerW)
            val h = minOf(Theme.dp(ctx, 440), (m.screenH * 0.82f).toInt())
            layoutParams = FrameLayout.LayoutParams(w, h, Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, vod.name, sp = 18f, color = Theme.PAPER_100, bold = true, maxLines = 1))
        if (vod.content.isNotBlank()) {
            card.addView(Theme.label(ctx, vod.content, sp = 12.5f, color = Theme.PAPER_70, maxLines = 2).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    topMargin = Theme.dp(ctx, 6)
                    bottomMargin = Theme.dp(ctx, 10)
                }
            })
        }

        val lineTabs = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; clipChildren = false }
        val epScroll = Theme.focusScrollView(ctx).apply { isFocusable = false }
        val epWrap = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }

        var firstEp: View? = null
        fun showLine(lineIdx: Int) {
            epWrap.removeAllViews()
            val line = lines[lineIdx]
            var row: LinearLayout? = null
            line.episodes.forEachIndexed { i, ep ->
                if (i % 4 == 0) {
                    row = LinearLayout(ctx).apply {
                        orientation = LinearLayout.HORIZONTAL
                        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                            bottomMargin = Theme.dp(ctx, 8)
                        }
                    }
                    epWrap.addView(row)
                }
                val btn = Theme.pillButton(ctx, ep.name, padH = 12, padV = 7, sp = 12.5f, maxTextWidthDp = 120).apply {
                    layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                        if (i % 4 != 3) rightMargin = Theme.dp(ctx, 8)
                    }
                    setOnClickListener {
                        closeOverlay()
                        nav.openTvBoxPlayer(site, vod, lines, lineIdx, i)
                    }
                }
                if (firstEp == null) firstEp = btn
                row?.addView(btn)
            }
        }

        lines.forEachIndexed { idx, line ->
            val tab = Theme.pillButton(ctx, line.flag, primary = idx == 0, padH = 12, padV = 6, sp = 12.5f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    rightMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener { showLine(idx) }
            }
            lineTabs.addView(tab)
        }
        val tabScroll = android.widget.HorizontalScrollView(ctx).apply {
            isHorizontalScrollBarEnabled = false
            isFocusable = false
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
            addView(lineTabs)
        }
        card.addView(tabScroll)
        epScroll.addView(epWrap)
        card.addView(epScroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        showLine(0)

        scrim.addView(card)
        showOverlay(scrim, firstEp ?: lineTabs)
    }

    private fun openSitePicker() {
        val cfg = activeConfig ?: return
        closeOverlay()
        val scrim = FrameLayout(ctx).apply { setBackgroundColor(Theme.SCRIM); isClickable = true }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 24), Theme.dp(ctx, 20), Theme.dp(ctx, 24), Theme.dp(ctx, 20))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            layoutParams = FrameLayout.LayoutParams(minOf(Theme.dp(ctx, 520), m.innerW), minOf(Theme.dp(ctx, 430), (m.screenH * 0.8f).toInt()), Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, "切换 TVBox 站点（共 ${cfg.sites.size} 个）", sp = 17f, color = Theme.PAPER_100, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
        })
        val scroll = Theme.focusScrollView(ctx).apply { isFocusable = false }
        val list = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        var initial: View? = null
        for (site in cfg.sites) {
            val selected = site.key == activeSite?.key
            val btn = Theme.pillButton(ctx, if (selected) "✓ ${site.name}" else site.name, primary = selected, padH = 14, padV = 9, sp = 13.5f).apply {
                layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                    bottomMargin = Theme.dp(ctx, 8)
                }
                setOnClickListener {
                    closeOverlay()
                    selectSite(site)
                }
            }
            if (selected || initial == null) initial = btn
            list.addView(btn)
        }
        scroll.addView(list)
        card.addView(scroll, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        scrim.addView(card)
        showOverlay(scrim, initial ?: card)
    }

    private fun openSearchModal() {
        closeOverlay()
        val scrim = FrameLayout(ctx).apply { setBackgroundColor(Theme.SCRIM); isClickable = true }
        val card = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 26), Theme.dp(ctx, 22), Theme.dp(ctx, 26), Theme.dp(ctx, 22))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
            layoutParams = FrameLayout.LayoutParams(minOf(Theme.dp(ctx, 500), m.innerW), ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER)
        }
        card.addView(Theme.label(ctx, "搜索当前线路影视", sp = 17f, color = Theme.PAPER_100, bold = true).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 12)
            }
        })
        val edit = EditText(ctx).apply {
            hint = "输入片名关键词"
            setTextColor(Theme.PAPER_100)
            setHintTextColor(Theme.PAPER_52)
            isSingleLine = true
            inputType = InputType.TYPE_CLASS_TEXT
            imeOptions = EditorInfo.IME_ACTION_SEARCH
            setPadding(Theme.dp(ctx, 14), Theme.dp(ctx, 10), Theme.dp(ctx, 14), Theme.dp(ctx, 10))
            background = Theme.focusBox(ctx, Theme.INK_900, Theme.INK_850, Theme.LINE_2, Theme.BAMBOO_400, radiusDp = 10)
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                bottomMargin = Theme.dp(ctx, 14)
            }
        }
        card.addView(edit)
        val row = LinearLayout(ctx).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
        row.addView(Theme.pillButton(ctx, Copy.Action.CANCEL, padH = 14, padV = 7, sp = 13f).apply {
            layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 10)
            }
            setOnClickListener { closeOverlay() }
        })
        row.addView(Theme.pillButton(ctx, "搜索", primary = true, padH = 18, padV = 7, sp = 13f).apply {
            setOnClickListener {
                val kw = edit.text.toString().trim()
                if (kw.isNotEmpty()) {
                    closeOverlay()
                    runSearch(kw)
                }
            }
        })
        card.addView(row)
        scrim.addView(card)
        showOverlay(scrim, edit)
    }

    private fun showOverlay(scrim: View, target: View) {
        overlayView = scrim
        mainCol.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        root.addView(scrim, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        target.post { target.requestFocus() }
    }

    private fun closeOverlay() {
        val v = overlayView ?: return
        overlayView = null
        mainCol.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
        root.removeView(v)
        sitePickerBtn.requestFocus()
    }
}
