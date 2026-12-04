package app.panda.tv.ui

import android.content.Context
import android.os.Bundle
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.ScrollView
import android.widget.TextView
import androidx.leanback.widget.VerticalGridView
import androidx.recyclerview.widget.RecyclerView
import app.panda.tv.model.Copy
import app.panda.tv.tvbox.LiveChannel
import app.panda.tv.tvbox.LiveSourceState
import app.panda.tv.tvbox.ParsedLivePlaylist
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Categories stay in reach of the D-pad; source management lives in a separate picker. */
class LiveScreen(ctx: Context, nav: Navigator, private val restored: Bundle? = null) : Screen(ctx, nav) {
    override val activeTab = "live"
    override val chromeFocusKey = "live"

    private val m = Theme.metrics(ctx)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val root = FrameLayout(ctx).apply { setBackgroundColor(Theme.INK_950) }
    private val content = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(m.pageH, Theme.dp(ctx, 10), m.pageH, Theme.dp(ctx, 14))
    }
    private val sourceBtn = Theme.navPill(ctx, Copy.Live.SOURCES).apply { maxWidth = Theme.dp(ctx, 240); maxLines = 1 }
    private val refreshBtn = Theme.pillButton(ctx, Copy.Live.REFRESH, icon = TvIcon.REFRESH, padH = 13, padV = 7)
    private val manageBtn = Theme.pillButton(ctx, Copy.Live.MANAGE, icon = TvIcon.SETTINGS, padH = 13, padV = 7)
    private val groupBox = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(Theme.dp(ctx, 4), Theme.dp(ctx, 4), Theme.dp(ctx, 4), Theme.dp(ctx, 12))
    }
    private val groupButtons = linkedMapOf<String?, TextView>()
    private val titleTv = Theme.label(ctx, Copy.Live.ALL_GROUPS, sp = 19f, color = Theme.PAPER_100, bold = true)
    private val countTv = Theme.label(ctx, "", sp = 12f, color = Theme.PAPER_52)
    private val gridBox = FrameLayout(ctx).apply { clipChildren = true; clipToPadding = true }
    private val grid = Theme.verticalGrid(ctx, gridBox).apply {
        setHorizontalSpacing(Theme.dp(ctx, 12))
        setVerticalSpacing(Theme.dp(ctx, 12))
        setPadding(Theme.dp(ctx, 6), Theme.dp(ctx, 6), Theme.dp(ctx, 6), Theme.dp(ctx, 24))
        Theme.bindGridHeaderNavigation(this, columns = 3) { sourceBtn }
    }
    private val statusTv = Theme.label(ctx, "", sp = 14f, color = Theme.PAPER_52, maxLines = 3).apply {
        gravity = Gravity.CENTER
        visibility = View.GONE
    }
    private val loadingBox = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        gravity = Gravity.CENTER
        visibility = View.GONE
        addView(ProgressBar(ctx).apply {
            indeterminateTintList = android.content.res.ColorStateList.valueOf(Theme.BAMBOO_400)
        }, LinearLayout.LayoutParams(Theme.dp(ctx, 38), Theme.dp(ctx, 38)))
        addView(Theme.label(ctx, Copy.Live.LOADING, sp = 14f, color = Theme.PAPER_70).apply {
            setPadding(0, Theme.dp(ctx, 12), 0, 0)
        })
    }
    private var playlist: ParsedLivePlaylist? = null
    private var visibleChannels: List<LiveChannel> = emptyList()
    private var activeSourceId: String? = nav.app.tvBox.liveStore.get().activeSourceId
    private var selectedGroup: String? = restored?.getString("group")
    private val groupFocus = mutableMapOf<String?, String>()
    private var loading = false
    private var loadGeneration = 0
    private var loadJob: Job? = null
    private var unsubscribeLive: (() -> Unit)? = null
    private var sourcePicker: View? = null
    private var sourceGrid: VerticalGridView? = null
    override val view: View get() = root

    init {
        restored?.getString("channelId")?.let { groupFocus[selectedGroup] = it }
        buildLayout()
        updateSource(nav.app.tvBox.liveStore.get())
        unsubscribeLive = nav.app.tvBox.liveStore.subscribe { state -> root.post { onStoreChanged(state) } }
    }

    override fun saveRoute(): Bundle = super.saveRoute().apply {
        putString("page", "live")
        putString("sourceId", activeSourceId)
        putString("group", selectedGroup)
        putString("channelId", groupFocus[selectedGroup])
    }

    override fun onShown() {
        if (playlist == null && !loading) load(activeSourceId)
        // Remembering a playing channel must not rebuild categories or reset grid focus.
        for (index in 0 until grid.childCount) {
            val card = grid.getChildAt(index)
            val position = grid.getChildAdapterPosition(card)
            card.isSelected = visibleChannels.getOrNull(position)?.id == nav.app.tvBox.liveStore.get().lastChannelId
        }
    }

    override fun onDestroy() { unsubscribeLive?.invoke(); scope.cancel() }

    override fun onBackPressed(): Boolean {
        if (sourcePicker == null) return false
        closeSourcePicker()
        return true
    }

    override fun dispatchRemoteKey(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return false
        sourceGrid?.let { picker ->
            return when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> true
                KeyEvent.KEYCODE_DPAD_UP -> picker.selectedPosition <= 0
                KeyEvent.KEYCODE_DPAD_DOWN -> picker.selectedPosition >= (picker.adapter?.itemCount ?: 0) - 1
                else -> false
            }
        }
        if (grid.hasFocus() && event.keyCode == KeyEvent.KEYCODE_DPAD_LEFT) {
            val position = grid.findFocus()?.let { grid.findContainingViewHolder(it)?.bindingAdapterPosition } ?: grid.selectedPosition
            if (position >= 0 && position % 3 == 0) {
                groupButtons[selectedGroup]?.requestFocus()
                return true
            }
        }
        return false
    }

    private fun buildLayout() {
        val header = LinearLayout(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            setPadding(0, 0, 0, Theme.dp(ctx, 16))
        }
        header.addView(Theme.label(ctx, Copy.Live.TITLE, sp = 25f, color = Theme.PAPER_100, bold = true), LinearLayout.LayoutParams(0, -2, 1f))
        sourceBtn.setOnClickListener { openSourcePicker() }
        refreshBtn.setOnClickListener { if (!loading) load(activeSourceId, refresh = true) }
        manageBtn.setOnClickListener { nav.openTvBoxConfig() }
        for (button in listOf(sourceBtn, refreshBtn, manageBtn)) {
            header.addView(button, LinearLayout.LayoutParams(-2, -2).apply { leftMargin = Theme.dp(ctx, 8) })
            button.setOnKeyListener { _, key, event ->
                if (event.action == KeyEvent.ACTION_DOWN && key == KeyEvent.KEYCODE_DPAD_DOWN) {
                    if (visibleChannels.isNotEmpty()) focusChannels() else groupButtons[selectedGroup]?.requestFocus()
                    true
                } else false
            }
        }
        content.addView(header)
        val row = LinearLayout(ctx)
        val categories = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        categories.addView(Theme.label(ctx, Copy.Live.GROUPS, sp = 12f, color = Theme.PAPER_52).apply {
            setPadding(Theme.dp(ctx, 16), Theme.dp(ctx, 8), 0, Theme.dp(ctx, 10))
        })
        categories.addView(ScrollView(ctx).apply {
            isFocusable = false
            isVerticalScrollBarEnabled = false
            addView(groupBox)
        }, LinearLayout.LayoutParams(-1, 0, 1f))
        row.addView(categories, LinearLayout.LayoutParams(Theme.dp(ctx, 170), -1).apply { rightMargin = Theme.dp(ctx, 22) })
        val channels = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        val heading = LinearLayout(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            setPadding(Theme.dp(ctx, 6), 0, Theme.dp(ctx, 6), Theme.dp(ctx, 10))
        }
        heading.addView(titleTv, LinearLayout.LayoutParams(0, -2, 1f))
        heading.addView(countTv)
        channels.addView(heading)
        gridBox.addView(grid, FrameLayout.LayoutParams(-1, -1))
        gridBox.addView(statusTv, FrameLayout.LayoutParams(-1, -1))
        gridBox.addView(loadingBox, FrameLayout.LayoutParams(-1, -1))
        channels.addView(gridBox, LinearLayout.LayoutParams(-1, 0, 1f))
        channels.addView(Theme.label(ctx, Copy.Live.BROWSE_HINT, sp = 11f, color = Theme.PAPER_32).apply {
            setPadding(Theme.dp(ctx, 6), Theme.dp(ctx, 8), 0, 0)
        })
        row.addView(channels, LinearLayout.LayoutParams(0, -1, 1f))
        content.addView(row, LinearLayout.LayoutParams(-1, 0, 1f))
        root.addView(content, FrameLayout.LayoutParams(-1, -1))
    }

    private fun onStoreChanged(state: LiveSourceState) {
        if (state.sources.none { it.channelCount > 0 }) {
            if (root.isAttachedToWindow) nav.openHome()
            return
        }
        updateSource(state)
        if (state.activeSourceId != activeSourceId) {
            activeSourceId = state.activeSourceId
            selectedGroup = null
            groupFocus.clear()
            closeSourcePicker()
            load(activeSourceId)
        }
    }

    private fun updateSource(state: LiveSourceState) {
        sourceBtn.text = "${state.activeSource()?.name ?: Copy.Live.SOURCES} ▾"
        sourceBtn.contentDescription = "${Copy.Live.SOURCES}：${state.activeSource()?.name.orEmpty()}"
    }

    private fun load(sourceId: String?, refresh: Boolean = false) {
        val generation = ++loadGeneration
        loadJob?.cancel()
        loading = true
        playlist = null
        visibleChannels = emptyList()
        grid.adapter = null
        groupButtons.clear()
        groupBox.removeAllViews()
        countTv.text = ""
        statusTv.visibility = View.GONE
        loadingBox.visibility = View.VISIBLE
        loadJob = scope.launch {
            try {
                val loaded = withContext(Dispatchers.IO) {
                    if (refresh && sourceId != null) nav.app.tvBox.refreshLiveSource(sourceId)
                    else nav.app.tvBox.loadLivePlaylist(sourceId)
                }
                if (generation != loadGeneration) return@launch
                if (loaded == null || loaded.channels.isEmpty()) {
                    statusTv.text = Copy.Live.SOURCE_UNAVAILABLE
                    statusTv.visibility = View.VISIBLE
                    return@launch
                }
                playlist = loaded
                if (loaded.groups.none { it.name == selectedGroup }) selectedGroup = null
                renderGroups(loaded)
                renderChannels()
                if (refresh) nav.toast(Copy.Live.REFRESHED)
                else grid.post { if (root.isAttachedToWindow && sourcePicker == null) focusChannels() }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (generation == loadGeneration) {
                    statusTv.text = Copy.Live.SOURCE_UNAVAILABLE
                    statusTv.visibility = View.VISIBLE
                }
            } finally {
                if (generation == loadGeneration) { loading = false; loadingBox.visibility = View.GONE }
            }
        }
    }

    private fun renderGroups(loaded: ParsedLivePlaylist) {
        val groups = listOf(null to loaded.channels.size) + loaded.groups.filter { it.channels.isNotEmpty() }.map { it.name to it.channels.size }
        for ((name, count) in groups) {
            val button = Theme.navPill(ctx, "${name ?: Copy.Live.ALL_GROUPS}  $count").apply {
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                maxLines = 1
                isSelected = name == selectedGroup
                setPadding(Theme.dp(ctx, 12), Theme.dp(ctx, 12), Theme.dp(ctx, 12), Theme.dp(ctx, 12))
                setOnFocusChangeListener { _, focused ->
                    if (focused) { rememberControlFocus(this); selectGroup(name) }
                }
                setOnClickListener { selectGroup(name); focusChannels() }
                setOnKeyListener { _, key, event ->
                    if (event.action != KeyEvent.ACTION_DOWN) false
                    else when (key) {
                        KeyEvent.KEYCODE_DPAD_RIGHT -> { focusChannels(); true }
                        KeyEvent.KEYCODE_DPAD_LEFT -> true
                        KeyEvent.KEYCODE_DPAD_UP -> if (name == null) { sourceBtn.requestFocus(); true } else false
                        else -> false
                    }
                }
            }
            groupButtons[name] = button
            groupBox.addView(button, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = Theme.dp(ctx, 5) })
        }
    }

    private fun selectGroup(name: String?) {
        if (selectedGroup == name) return
        selectedGroup = name
        groupButtons.forEach { (group, button) -> button.isSelected = group == name }
        renderChannels()
    }

    private fun renderChannels() {
        val loaded = playlist ?: return
        visibleChannels = if (selectedGroup == null) loaded.channels else loaded.groups.firstOrNull { it.name == selectedGroup }?.channels.orEmpty()
        titleTv.text = selectedGroup ?: Copy.Live.ALL_GROUPS
        countTv.text = Copy.fmt(Copy.Live.CHANNEL_COUNT, "n" to visibleChannels.size)
        grid.adapter = ChannelAdapter(visibleChannels)
        val wanted = groupFocus[selectedGroup] ?: nav.app.tvBox.liveStore.get().lastChannelId
        grid.selectedPosition = visibleChannels.indexOfFirst { it.id == wanted }.coerceAtLeast(0)
    }

    private fun focusChannels() { if (visibleChannels.isNotEmpty()) grid.requestFocus() }

    private fun openSourcePicker() {
        if (sourcePicker != null) return
        val state = nav.app.tvBox.liveStore.get()
        val scrim = FrameLayout(ctx).apply { setBackgroundColor(Theme.SCRIM); isClickable = true }
        val panel = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(Theme.dp(ctx, 24), Theme.dp(ctx, 22), Theme.dp(ctx, 24), Theme.dp(ctx, 18))
            background = Theme.box(Theme.GLASS_STRONG, Theme.LINE_2, radiusDp = 16, ctx = ctx)
        }
        panel.addView(Theme.label(ctx, Copy.Live.SOURCES, sp = 21f, color = Theme.PAPER_100, bold = true))
        val list = Theme.verticalGrid(ctx).apply {
            setNumColumns(1)
            setVerticalSpacing(Theme.dp(ctx, 6))
            setPadding(Theme.dp(ctx, 4), Theme.dp(ctx, 16), Theme.dp(ctx, 4), Theme.dp(ctx, 12))
        }
        list.adapter = object : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
            override fun getItemCount() = state.sources.size
            override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(Theme.navPill(ctx, "").apply {
                gravity = Gravity.START or Gravity.CENTER_VERTICAL
                maxLines = 1
                layoutParams = RecyclerView.LayoutParams(-1, -2)
            }) {}
            override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
                val source = state.sources[position]
                (holder.itemView as TextView).apply {
                    text = "${source.name} · ${Copy.fmt(Copy.Live.CHANNEL_COUNT, "n" to source.channelCount)}"
                    isSelected = source.id == activeSourceId
                    setOnClickListener {
                        closeSourcePicker()
                        if (source.id != activeSourceId) nav.app.tvBox.liveStore.setActive(source.id)
                    }
                }
            }
        }
        panel.addView(list, LinearLayout.LayoutParams(-1, 0, 1f))
        panel.addView(Theme.label(ctx, Copy.Live.SOURCE_HINT, sp = 12f, color = Theme.PAPER_52))
        scrim.addView(panel, FrameLayout.LayoutParams(Theme.dp(ctx, 500), Theme.dp(ctx, 330), Gravity.CENTER))
        root.addView(scrim, FrameLayout.LayoutParams(-1, -1))
        content.descendantFocusability = ViewGroup.FOCUS_BLOCK_DESCENDANTS
        sourcePicker = scrim
        sourceGrid = list
        list.selectedPosition = state.sources.indexOfFirst { it.id == activeSourceId }.coerceAtLeast(0)
        list.requestFocus()
    }

    private fun closeSourcePicker() {
        val picker = sourcePicker ?: return
        root.removeView(picker)
        sourcePicker = null
        sourceGrid = null
        content.descendantFocusability = ViewGroup.FOCUS_AFTER_DESCENDANTS
        sourceBtn.requestFocus()
    }

    private inner class ChannelAdapter(private val channels: List<LiveChannel>) : RecyclerView.Adapter<RecyclerView.ViewHolder>() {
        override fun getItemCount() = channels.size
        override fun getItemId(position: Int) = channels[position].id.hashCode().toLong()
        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int) = object : RecyclerView.ViewHolder(buildChannelCard()) {}
        override fun onBindViewHolder(holder: RecyclerView.ViewHolder, position: Int) {
            val channel = channels[position]
            val row = holder.itemView as LinearLayout
            (row.getChildAt(0) as TextView).text = String.format(java.util.Locale.US, "%03d", channel.number)
            val labels = row.getChildAt(1) as LinearLayout
            (labels.getChildAt(0) as TextView).text = channel.name
            (labels.getChildAt(1) as TextView).text = channel.group + if (channel.lines.size > 1) " · ${channel.lines.size} ${Copy.Live.LINES}" else ""
            row.isSelected = channel.id == nav.app.tvBox.liveStore.get().lastChannelId
            row.setOnClickListener { nav.openLivePlayer(channel.id) }
            row.setOnFocusChangeListener { _, focused ->
                if (focused) { groupFocus[selectedGroup] = channel.id; rememberGridFocus(grid, position) }
            }
        }
    }

    private fun buildChannelCard(): LinearLayout = LinearLayout(ctx).apply {
        gravity = Gravity.CENTER_VERTICAL
        isFocusable = true
        isFocusableInTouchMode = true
        isClickable = true
        setPadding(Theme.dp(ctx, 14), Theme.dp(ctx, 16), Theme.dp(ctx, 14), Theme.dp(ctx, 16))
        background = Theme.focusBox(ctx, Theme.INK_900, Theme.INK_850, Theme.LINE, radiusDp = 12)
        layoutParams = RecyclerView.LayoutParams(-1, -2)
        addView(Theme.label(ctx, "000", sp = 13f, color = Theme.BAMBOO_400, bold = true), LinearLayout.LayoutParams(Theme.dp(ctx, 34), -2))
        addView(LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            addView(Theme.label(ctx, "", sp = 16f, color = Theme.PAPER_100, bold = true, maxLines = 1))
            addView(Theme.label(ctx, "", sp = 11f, color = Theme.PAPER_52, maxLines = 1).apply { setPadding(0, Theme.dp(ctx, 4), 0, 0) })
        }, LinearLayout.LayoutParams(0, -2, 1f))
    }
}
