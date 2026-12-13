package app.panda.tv.ui

import android.content.Context
import android.graphics.Color
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.LinearLayout
import android.widget.TextView
import androidx.leanback.widget.BaseGridView
import androidx.recyclerview.widget.RecyclerView
import app.panda.tv.model.ChannelFilters
import app.panda.tv.model.ChannelQuery
import app.panda.tv.model.Copy

internal fun filterSummary(values: Set<String>, limit: Int = 2): String {
    if (values.isEmpty()) return Copy.Channel.ALL
    val years = values.mapNotNull { it.toIntOrNull() }.sorted()
    if (years.size == values.size && years.size > 1 && years.last() - years.first() == years.size - 1) {
        return "${years.first()}–${years.last()}"
    }
    val visible = values.take(limit).joinToString("、")
    return if (values.size > limit) "$visible +${values.size - limit}" else visible
}

internal fun channelSummary(groups: List<Set<String>>, width: Int, measure: (String) -> Float): String {
    val parts = groups.map { filterSummary(it) }.toMutableList()
    val separator = "  ·  "
    if (width <= 0) return parts.joinToString(separator)
    // Collapse the group that frees the most space first. A year range is already compact.
    val compact = groups.map { filterSummary(it, 1) }
    val savings = parts.indices.map { measure(parts[it]) - measure(compact[it]) }
    for (index in parts.indices.sortedByDescending { savings[it] }) {
        if (measure(parts.joinToString(separator)) <= width || savings[index] <= 0f) break
        parts[index] = compact[index]
    }
    return parts.joinToString(separator)
}

internal class ChannelFilterPanel(
    ctx: Context,
    channel: String,
    filters: ChannelFilters,
    private val onPick: (ChannelQuery) -> Unit,
    onDismiss: () -> Unit,
) : LinearLayout(ctx) {
    private enum class Category(val label: String) {
        GENRE(Copy.Channel.GENRE), REGION(Copy.Channel.REGION), YEAR(Copy.Channel.YEAR)
    }

    private val choices = mapOf(
        Category.GENRE to listOf(Copy.Channel.ALL) + filters.genres,
        Category.REGION to listOf(Copy.Channel.ALL) + filters.regions,
        Category.YEAR to listOf(Copy.Channel.ALL) + filters.years,
    )
    private val metrics = Theme.metrics(ctx)
    private val columns = if (Theme.fontScale(ctx) > 1f) 5 else 7
    private val optionHeight = Theme.dp(ctx, 37)
    private val gap = Theme.dp(ctx, 6)
    private val rail = LinearLayout(ctx).apply {
        orientation = LinearLayout.VERTICAL
        clipChildren = false
    }
    private val categoryButtons = mutableMapOf<Category, LinearLayout>()
    private val values = mutableMapOf<Category, TextView>()
    private var category = Category.GENRE
    private var query = ChannelQuery()
    private val options = OptionAdapter()
    private val grid = Theme.verticalGrid(ctx).apply {
        setNumColumns(columns)
        setHorizontalSpacing(gap)
        setVerticalSpacing(gap)
        setWindowAlignment(BaseGridView.WINDOW_ALIGN_BOTH_EDGE)
        setSmoothScrollMaxPendingMoves(2)
        clipChildren = true
        adapter = options
    }

    init {
        visibility = GONE
        orientation = VERTICAL
        setPadding(metrics.pageH, Theme.dp(ctx, 6), metrics.pageH, 0)
        val head = LinearLayout(ctx).apply {
            gravity = Gravity.CENTER_VERTICAL
            addView(Theme.label(ctx, "${channel}筛选", sp = 21f, color = Theme.PAPER_50, bold = true),
                LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f))
            addView(TvIconView(ctx, TvIcon.BACK, Theme.PAPER_70), Theme.dp(ctx, 16), Theme.dp(ctx, 16))
            addView(Theme.label(ctx, "返回收起", sp = 13f, color = Theme.PAPER_70).apply {
                setPadding(Theme.dp(ctx, 6), 0, 0, 0)
            })
            setOnClickListener { onDismiss() }
            isFocusable = false
        }
        addView(head)
        val body = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            clipChildren = false
            addView(rail, LinearLayout.LayoutParams(Theme.dp(ctx, if (columns == 5) 246 else 196), LayoutParams.MATCH_PARENT))
            addView(Theme.hairline(ctx), LinearLayout.LayoutParams(1, LayoutParams.MATCH_PARENT).apply {
                setMargins(Theme.dp(ctx, 18), gap, Theme.dp(ctx, 18), gap)
            })
            addView(grid, LinearLayout.LayoutParams(0, optionHeight * 3 + gap * 2, 1f))
        }
        addView(body, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply { topMargin = gap * 2 })
        addView(Theme.hairline(ctx), LayoutParams(LayoutParams.MATCH_PARENT, 1).apply { topMargin = gap * 2 })

        for (entry in Category.entries) {
            val value = Theme.label(ctx, sp = 12f, color = Theme.PAPER_70).apply { gravity = Gravity.END }
            values[entry] = value
            value.addOnLayoutChangeListener { _, left, _, right, _, oldLeft, _, oldRight, _ ->
                if (right - left != oldRight - oldLeft) updateSelectionLabel(entry)
            }
            val button = LinearLayout(ctx).apply {
                gravity = Gravity.CENTER_VERTICAL
                isFocusable = true
                isFocusableInTouchMode = true
                val pad = Theme.dp(ctx, 13)
                setPadding(pad, 0, pad, 0)
                background = Theme.focusBox(ctx, Color.TRANSPARENT, Theme.PAPER_50, normalStroke = 0,
                    focusedStroke = 0, selectedBg = Color.TRANSPARENT, selectedStroke = 0, radiusDp = 10)
                addView(Theme.label(ctx, entry.label, sp = 15.5f, bold = true))
                addView(value, LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1f).apply { leftMargin = gap })
                val size = Theme.dp(ctx, 15)
                addView(TvIconView(ctx, TvIcon.CHEVRON_RIGHT), LinearLayout.LayoutParams(size, size).apply { leftMargin = gap })
            }
            categoryButtons[entry] = button
            rail.addView(button, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, optionHeight).apply {
                if (entry != Category.YEAR) bottomMargin = gap
            })
            button.setOnClickListener {
                showCategory(entry)
                focusOptions()
            }
            button.setOnFocusChangeListener { _, focused ->
                if (focused) showCategory(entry)
                updateCategory(entry, button)
            }
            button.setOnKeyListener { _, code, event ->
                if (event.action != KeyEvent.ACTION_DOWN) return@setOnKeyListener false
                when (code) {
                    KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN -> {
                        val step = if (code == KeyEvent.KEYCODE_DPAD_UP) -1 else 1
                        Category.entries.getOrNull(entry.ordinal + step)?.let { categoryButtons.getValue(it).requestFocus() }
                        true
                    }
                    KeyEvent.KEYCODE_DPAD_RIGHT -> {
                        focusOptions()
                        true
                    }
                    KeyEvent.KEYCODE_DPAD_LEFT -> true
                    else -> false
                }
            }
        }

        grid.setOnKeyInterceptListener { event ->
            val position = grid.selectedPosition
            val last = options.itemCount - 1
            if (event.action != KeyEvent.ACTION_DOWN || position !in 0..last) return@setOnKeyInterceptListener false
            when (event.keyCode) {
                KeyEvent.KEYCODE_DPAD_LEFT -> position % columns == 0 && categoryButtons.getValue(category).requestFocus()
                KeyEvent.KEYCODE_DPAD_RIGHT -> position == last || position % columns == columns - 1
                KeyEvent.KEYCODE_DPAD_UP -> position < columns
                KeyEvent.KEYCODE_DPAD_DOWN -> {
                    if (position / columns == last / columns) true
                    else if (position + columns > last) {
                        grid.setSelectedPositionSmooth(last)
                        true
                    }
                    else false
                }
                else -> false
            }
        }
    }

    fun open(withQuery: ChannelQuery) {
        query = withQuery
        visibility = VISIBLE
        for (entry in values.keys) updateSelectionLabel(entry)
        showCategory(category)
        categoryButtons.getValue(category).requestFocus()
        Theme.reveal(this, -Theme.dp(context, 6))
    }

    private fun selected(entry: Category): Set<String> = when (entry) {
        Category.GENRE -> query.genres
        Category.REGION -> query.regions
        Category.YEAR -> query.years
    }

    private fun updateSelectionLabel(entry: Category) {
        val label = values.getValue(entry)
        val selections = selected(entry)
        label.text = channelSummary(listOf(selections), label.width, label.paint::measureText)
        label.contentDescription = selections.joinToString("、").ifEmpty { Copy.Channel.ALL }
    }

    private fun showCategory(entry: Category) {
        category = entry
        val labels = choices.getValue(entry)
        val selection = selected(entry)
        if (options.labels !== labels || options.selection != selection) {
            options.labels = labels
            options.selection = selection
            options.notifyDataSetChanged()
            grid.selectedPosition = labels.indexOf(selection.lastOrNull()).coerceAtLeast(0)
        }
        for ((key, button) in categoryButtons) updateCategory(key, button)
    }

    private fun updateCategory(key: Category, button: LinearLayout) {
        button.isSelected = key == category
        val foreground = when {
            button.hasFocus() -> Theme.INK_950
            button.isSelected -> Theme.BAMBOO_300
            else -> Theme.PAPER_100
        }
        (button.getChildAt(0) as TextView).setTextColor(foreground)
        (button.getChildAt(2) as TvIconView).setTint(if (button.isSelected) foreground else Theme.PAPER_32)
        values.getValue(key).setTextColor(if (button.hasFocus()) Theme.INK_700 else Theme.PAPER_70)
    }

    private fun focusOptions() {
        if (visibility == VISIBLE) grid.requestFocus()
    }

    private inner class OptionAdapter : RecyclerView.Adapter<OptionAdapter.Holder>() {
        var labels: List<String> = emptyList()
        var selection = emptySet<String>()

        override fun getItemCount(): Int = labels.size

        override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
            val label = Theme.optionLabel(context, sp = 14f).apply {
                // Let a tap toggle the option immediately. D-pad focus still works in key mode.
                isFocusableInTouchMode = false
                layoutParams = RecyclerView.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, optionHeight)
                setPadding(gap, 0, gap, 0)
            }
            return Holder(label)
        }

        override fun onBindViewHolder(holder: Holder, position: Int) {
            val boundCategory = category
            val label = labels[position]
            holder.bind(label)
            holder.label.setOnClickListener {
                if (category != boundCategory) return@setOnClickListener
                val before = selection
                selection = when {
                    label == Copy.Channel.ALL -> emptySet()
                    label in before -> before - label
                    else -> before + label
                }
                if (before == selection) return@setOnClickListener
                query = when (boundCategory) {
                    Category.GENRE -> query.copy(genres = selection)
                    Category.REGION -> query.copy(regions = selection)
                    Category.YEAR -> query.copy(years = selection)
                }
                updateSelectionLabel(category)
                for ((index, value) in labels.withIndex()) {
                    if (isChecked(value, before) != isChecked(value, selection)) notifyItemChanged(index)
                }
                onPick(query)
            }
        }

        private fun isChecked(value: String, checked: Set<String>) =
            if (value == Copy.Channel.ALL) checked.isEmpty() else value in checked

        inner class Holder(val label: TextView) : RecyclerView.ViewHolder(label) {
            fun bind(value: String) {
                label.isSelected = isChecked(value, selection)
                label.text = value
                val available = grid.width / columns - gap * 3
                label.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, Theme.textPx(context, 14f))
                val measured = label.paint.measureText(value)
                if (available > 0 && measured > available) {
                    label.setTextSize(android.util.TypedValue.COMPLEX_UNIT_PX, label.textSize * available / measured)
                }
            }
        }
    }
}
