package app.panda.tv.ui

import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import app.panda.tv.model.Copy
import app.panda.tv.tvbox.LiveChannel
import app.panda.tv.tvbox.LiveGuide
import app.panda.tv.tvbox.LiveProgramme
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** The guide is shared by the live landing page and the full-screen player. */
internal class ProgrammePanel(
    private val root: FrameLayout,
    private val scope: CoroutineScope,
    private val channel: LiveChannel,
    private val dismiss: () -> Unit,
    private val play: (LiveProgramme?) -> Unit,
) {
    private val ctx = root.context
    private val metrics = Theme.metrics(ctx)
    private val scrim = FrameLayout(ctx).apply {
        setBackgroundColor(Theme.SCRIM)
        setOnClickListener { close() }
    }
    private val dates = mutableListOf<TextView>()
    private val grid = Theme.verticalGrid(ctx).apply {
        setNumColumns(1)
        setVerticalSpacing(Theme.dp(ctx, 4))
        setPadding(0, Theme.dp(ctx, 3), 0, Theme.dp(ctx, 3))
        clipToPadding = true
    }
    private val status = Theme.label(ctx, color = Theme.PAPER_70).apply { gravity = Gravity.CENTER }
    private val retry = Theme.pillButton(ctx, Copy.Action.RETRY).apply {
        visibility = View.GONE
        setOnClickListener { load(focusList = true) }
    }
    private val today = LiveGuide.midnight(LiveGuide.now())
    private var selectedDay = 6
    private var loadJob: Job? = null
    private var focusListWhenReady = false
    private val lookups = Semaphore(2)
    private var rows: List<LiveProgramme> = emptyList()
    private val adapter = ProgrammeAdapter()
    private var ticker: Job? = null
    private var closed = false

    fun show() {
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            isClickable = true
            setBackgroundColor(Theme.GLASS_STRONG)
            setPadding(Theme.dp(ctx, 24), metrics.safeV, metrics.pageH, metrics.safeV)
        }
        val heading = LinearLayout(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(Theme.label(ctx, channel.name, 20f, bold = true), LinearLayout.LayoutParams(0, -2, 1f))
            addView(Theme.label(ctx, "节目单", 14f, Theme.PAPER_70))
        }
        body.addView(heading, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = Theme.dp(ctx, 16) })
        val columns = LinearLayout(ctx)
        val rail = LinearLayout(ctx).apply { orientation = LinearLayout.VERTICAL }
        for (index in 0..7) {
            val label = when (index) {
                7 -> "明天"
                6 -> "今天"
                5 -> "昨天"
                else -> LiveGuide.time(day(index), "MM/dd")
            }
            val date = Theme.optionLabel(ctx, 14f).apply {
                text = label
                isSelected = index == selectedDay
                setOnFocusChangeListener { _, focused ->
                    if (focused && !closed && index != selectedDay) {
                        selectedDay = index
                        dates.forEachIndexed { i, view -> view.isSelected = i == index }
                        load(focusList = false)
                    }
                }
                setOnClickListener { focusList() }
            }
            dates.add(date)
            rail.addView(date, LinearLayout.LayoutParams(-1, Theme.dp(ctx, 40)).apply { bottomMargin = Theme.dp(ctx, 4) })
        }
        columns.addView(Theme.focusScrollView(ctx).apply {
            isFocusable = false
            isVerticalScrollBarEnabled = false
            addView(rail)
        }, LinearLayout.LayoutParams(Theme.dp(ctx, 86), -1).apply { rightMargin = Theme.dp(ctx, 16) })
        val list = FrameLayout(ctx)
        list.addView(grid, FrameLayout.LayoutParams(-1, -1))
        list.addView(LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            addView(status)
            addView(retry, LinearLayout.LayoutParams(-2, -2).apply { topMargin = Theme.dp(ctx, 12) })
        }, FrameLayout.LayoutParams(-1, -1))
        columns.addView(list, LinearLayout.LayoutParams(0, -1, 1f))
        body.addView(columns, LinearLayout.LayoutParams(-1, 0, 1f))
        scrim.addView(body, FrameLayout.LayoutParams(Theme.dp(ctx, if (Theme.fontScale(ctx) > 1f) 650 else 575), -1, Gravity.END))
        root.addView(scrim, FrameLayout.LayoutParams(-1, -1))
        dates[selectedDay].requestFocus()
        load(focusList = true)
        ticker = scope.launch {
            while (true) {
                delay(30_000)
                if (grid.adapter != null) adapter.refreshVisible()
            }
        }
    }

    private fun day(index: Int) = today + (index - 6) * LiveGuide.DAY

    private fun focusList() {
        when {
            retry.isShown -> retry.requestFocus()
            rows.isNotEmpty() -> grid.requestFocus()
            loadJob?.isActive == true -> focusListWhenReady = true
        }
    }

    fun key(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return false
        val inDates = dates[selectedDay].hasFocus()
        return when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_LEFT -> {
                focusListWhenReady = false
                if (!inDates) dates[selectedDay].requestFocus()
                true
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> { if (inDates) focusList(); true }
            KeyEvent.KEYCODE_DPAD_UP -> if (inDates) selectedDay == 0 else retry.hasFocus() || grid.selectedPosition <= 0
            KeyEvent.KEYCODE_DPAD_DOWN -> if (inDates) selectedDay == dates.lastIndex else retry.hasFocus() || grid.selectedPosition >= rows.lastIndex
            else -> false
        }
    }

    fun close() {
        if (closed) return
        closed = true
        loadJob?.cancel()
        ticker?.cancel()
        // Older Android versions can focus another date synchronously while recycling the focused row.
        root.removeView(scrim)
        grid.adapter = null
        dismiss()
    }

    private fun load(focusList: Boolean) {
        loadJob?.cancel()
        focusListWhenReady = focusList
        val date = day(selectedDay)
        dates[selectedDay].requestFocus()
        grid.adapter = null
        rows = emptyList()
        retry.visibility = View.GONE
        status.text = "正在加载…"
        loadJob = scope.launch {
            if (!focusList) delay(180)
            val result = withContext(Dispatchers.IO) {
                runCatching {
                    val now = LiveGuide.now()
                    if (date == LiveGuide.midnight(now)) LiveGuide.currentSchedule(channel, now).filter { it.start < date + LiveGuide.DAY }
                    else LiveGuide.load(channel, date)
                }
            }
            rows = result.getOrDefault(emptyList())
            if (result.isFailure) {
                status.text = "节目单加载失败"
                retry.visibility = View.VISIBLE
            } else if (rows.isEmpty()) {
                status.text = "暂无节目单"
            } else {
                status.text = ""
                val now = LiveGuide.now()
                grid.adapter = adapter
                grid.selectedPosition = rows.indexOfFirst { it.end > now }.coerceAtLeast(0)
            }
            if (focusListWhenReady) focusList()
            focusListWhenReady = false
        }
    }

    private inner class ProgrammeRow(val line: LinearLayout) : RecyclerView.ViewHolder(line) {
        val start = Theme.label(ctx, sp = 13f, color = Theme.PAPER_70)
        val title = Theme.label(ctx, sp = 14f)
        val state = Theme.label(ctx, sp = 12f, color = Theme.BAMBOO_300)
        var job: Job? = null
        var item: LiveProgramme? = null
        init {
            line.apply {
                isFocusable = true
                isFocusableInTouchMode = true
                gravity = Gravity.CENTER_VERTICAL
                setPadding(Theme.dp(ctx, 12), 0, Theme.dp(ctx, 12), 0)
                background = Theme.focusBox(ctx, 0, Theme.FILL_2, normalStroke = 0)
                layoutParams = RecyclerView.LayoutParams(-1, Theme.dp(ctx, 44))
                addView(start, LinearLayout.LayoutParams(Theme.sp(ctx, 52f), -2))
                addView(title, LinearLayout.LayoutParams(0, -2, 1f))
                addView(state, LinearLayout.LayoutParams(-2, -2).apply { leftMargin = Theme.dp(ctx, 6) })
            }
        }

        fun bind(programme: LiveProgramme) {
            item = programme
            job?.cancel()
            title.text = programme.title
            start.text = LiveGuide.time(programme.start)
            val now = LiveGuide.now()
            val live = programme.playing(now) && !programme.offAir
            line.isSelected = live
            line.setOnClickListener(null)
            line.isClickable = false
            state.setTextColor(Theme.PAPER_52)
            when {
                programme.offAir -> state.text = ""
                live -> action("直播中", null)
                programme.start > now -> state.text = "未播"
                LiveGuide.catchup(channel, programme, now).isNotEmpty() -> action("回放", programme)
                programme.column != null -> {
                    state.text = "已播"
                    job = scope.launch {
                        delay(150)
                        val recording = lookups.withPermit {
                            withContext(Dispatchers.IO) { runCatching { LiveGuide.recording(programme) }.getOrNull() }
                        }
                        if (recording != null) action("回放", programme)
                    }
                }
                else -> state.text = "已播"
            }
        }

        private fun action(label: String, programme: LiveProgramme?) {
            state.setTextColor(Theme.BAMBOO_300)
            state.text = label
            line.setOnClickListener {
                if (closed) return@setOnClickListener
                if (programme == null && item?.playing(LiveGuide.now()) != true) {
                    item?.let(::bind)
                } else {
                    close()
                    play(programme)
                }
            }
        }
    }

    private inner class ProgrammeAdapter : RecyclerView.Adapter<ProgrammeRow>() {
        override fun getItemCount() = rows.size
        override fun onCreateViewHolder(parent: ViewGroup, type: Int) = ProgrammeRow(LinearLayout(ctx))
        override fun onBindViewHolder(holder: ProgrammeRow, position: Int) = holder.bind(rows[position])
        override fun onViewRecycled(holder: ProgrammeRow) { holder.job?.cancel() }
        fun refreshVisible() {
            for (i in 0 until grid.childCount) {
                val row = grid.getChildViewHolder(grid.getChildAt(i)) as ProgrammeRow
                val programme = row.item ?: continue
                if (programme.playing(LiveGuide.now()) != row.line.isSelected || !row.line.isClickable) row.bind(programme)
            }
        }
    }
}
