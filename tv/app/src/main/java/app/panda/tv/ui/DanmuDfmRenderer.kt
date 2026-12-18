package app.panda.tv.ui

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Typeface
import app.panda.tv.playback.DanmuComment
import kotlin.math.roundToLong
import master.flame.danmaku.danmaku.model.BaseDanmaku
import master.flame.danmaku.danmaku.model.DanmakuTimer
import master.flame.danmaku.danmaku.model.Duration
import master.flame.danmaku.danmaku.model.FBDanmaku
import master.flame.danmaku.danmaku.model.FTDanmaku
import master.flame.danmaku.danmaku.model.IDisplayer
import master.flame.danmaku.danmaku.model.R2LDanmaku
import master.flame.danmaku.danmaku.model.android.AndroidDisplayer
import master.flame.danmaku.danmaku.model.android.DanmakuContext
import master.flame.danmaku.danmaku.util.DanmakuUtils

internal class DanmuDfmRenderer(
    private val width: Int,
    private val height: Int,
    private val inset: Int,
    private val lineHeight: Float,
    private val lanes: Int,
    private val textSizePx: Float,
    typeface: Typeface,
    stuffer: DanmuTextCacheStuffer,
    density: Float,
    densityDpi: Int,
    scaledDensity: Float,
    initialComments: List<DanmuComment>,
) {
    private data class Placed(val item: BaseDanmaku, val lane: Int, val top: Float)
    private data class CommentIdentity(val atMs: Long, val mode: Int, val color: Int, val text: String)
    private data class CommentKey(
        val atMs: Long,
        val mode: Int,
        val color: Int,
        val text: String,
        val ordinal: Int,
    )
    private data class IndexedComment(val comment: DanmuComment, val key: CommentKey)

    private interface LanePlaceable {
        fun assignLane(top: Float)
    }

    private class DanmuScrollDanmaku(duration: Duration) : R2LDanmaku(duration), LanePlaceable {
        override fun assignLane(top: Float) {
            y = top
        }

        override fun measure(displayer: IDisplayer, fromWorkerThread: Boolean) {
            super.measure(displayer, fromWorkerThread)
            val screenWidth = displayer.width
            if (screenWidth <= 0) return
            this.duration.setValue(DanmuDfmPolicy.scrollDurationMs(screenWidth, paintWidth))
            mDistance = (screenWidth + paintWidth).roundToLong().coerceAtMost(Int.MAX_VALUE.toLong()).toInt()
            mStepX = DanmuDfmPolicy.scrollStepPxPerMs(screenWidth)
        }
    }

    private class DanmuFixedTop(duration: Duration) : FTDanmaku(duration), LanePlaceable {
        override fun assignLane(top: Float) {
            y = top
        }
    }

    private class DanmuFixedBottom(duration: Duration) : FBDanmaku(duration), LanePlaceable {
        override fun assignLane(top: Float) {
            y = top
        }
    }

    private val timer = DanmakuTimer()
    private val context = DanmakuContext.create().apply {
        setTypeface(typeface)
        setDanmakuTransparency(ALPHA / 255f)
        setDanmakuStyle(IDisplayer.DANMAKU_STYLE_NONE)
        setMarginTop(inset)
        setDanmakuMargin(0)
        setCacheStuffer(stuffer, null)
    }
    private val displayer = (context.getDisplayer() as AndroidDisplayer).apply {
        setHardwareAccelerated(false)
        setDensities(density, densityDpi, scaledDensity)
        setMargin(0)
        setAllMarginTop(inset)
        setSize(width, height)
    }
    private val active = ArrayList<Placed>()
    private val handled = HashSet<CommentKey>()
    private var comments: List<IndexedComment> = emptyList()
    private var cursor = 0
    private var nextIndex = 0
    private var previous = -1.0
    private var initialized = false

    init {
        updateComments(initialComments)
    }

    fun updateComments(next: List<DanmuComment>) {
        val identities = HashMap<CommentIdentity, Int>()
        comments = next.sortedBy { it.atMs }.map { comment ->
            val identity = CommentIdentity(comment.atMs, comment.mode, comment.color, comment.text)
            val ordinal = identities[identity] ?: 0
            identities[identity] = ordinal + 1
            IndexedComment(comment, CommentKey(comment.atMs, comment.mode, comment.color, comment.text, ordinal))
        }
        if (!initialized) {
            cursor = 0
            return
        }
        val start = DanmuDfmPolicy.seekStartMs(previous)
        var index = comments.binarySearch { if (it.comment.atMs < start) -1 else 1 }.inv()
        while (index < comments.size && comments[index].key in handled) index++
        cursor = index
        handled.removeAll { it.atMs < start }
    }

    fun resetAt(nowMs: Long) {
        active.clear()
        handled.clear()
        timer.update(nowMs.coerceAtLeast(0L))
        cursor = 0
        previous = -1.0
        initialized = false
    }

    fun draw(canvas: Canvas, nowMs: Long, blocked: IntRange?) {
        val now = nowMs.coerceAtLeast(0L)
        if (!initialized || DanmuDfmPolicy.shouldReset(previous, now.toDouble())) {
            active.clear()
            handled.clear()
            val start = DanmuDfmPolicy.seekStartMs(now.toDouble())
            cursor = comments.binarySearch { if (it.comment.atMs < start) -1 else 1 }.inv()
            initialized = true
        }
        timer.update(now)
        advanceTo(now, blocked)
        previous = now.toDouble()
        prune(now)
        displayer.setExtraData(canvas)
        for (placed in active) {
            val item = placed.item
            item.layout(displayer, 0f, placed.top)
            if (!item.isShown()) continue
            if (item.getBottom() > height) continue
            item.draw(displayer)
        }
    }

    fun release() {
        active.clear()
        handled.clear()
        comments = emptyList()
    }

    private fun advanceTo(now: Long, blocked: IntRange?) {
        while (cursor < comments.size && comments[cursor].comment.atMs <= now) {
            val entry = comments[cursor++]
            if (!handled.add(entry.key)) continue
            place(entry.comment, blocked)
        }
        timer.update(now)
    }

    private fun place(comment: DanmuComment, blocked: IntRange?) {
        val item = createItem(comment)
        timer.update(comment.atMs)
        val lane = chooseLane(item, comment, blocked)
        if (lane < 0) return
        val top = DanmuDfmPolicy.laneTop(inset, lane, lineHeight)
        (item as LanePlaceable).assignLane(top)
        active.add(Placed(item, lane, top))
    }

    private fun createItem(comment: DanmuComment): BaseDanmaku {
        val item: BaseDanmaku = when {
            comment.mode == 1 -> DanmuScrollDanmaku(Duration(DanmuDfmPolicy.SCROLL_CROSSING_MS))
            comment.mode == 4 -> DanmuFixedBottom(Duration(DanmuDfmPolicy.FIXED_DURATION_MS))
            else -> DanmuFixedTop(Duration(DanmuDfmPolicy.FIXED_DURATION_MS))
        }
        item.text = comment.text
        item.textColor = comment.color or Color.BLACK
        item.textShadowColor = Color.BLACK
        item.textSize = textSizePx
        item.flags = context.mGlobalFlagValues
        item.setTimer(timer)
        item.setTime(comment.atMs)
        item.index = nextIndex++
        item.padding = 0
        item.setVisibility(false)
        item.measure(displayer, false)
        item.prepare(displayer, false)
        return item
    }

    private fun chooseLane(candidate: BaseDanmaku, comment: DanmuComment, blocked: IntRange?): Int {
        for (lane in DanmuDfmPolicy.laneOrder(lanes, comment.mode)) {
            if (DanmuDfmPolicy.isLaneBlocked(lane, inset, lineHeight, blocked)) continue
            val top = DanmuDfmPolicy.laneTop(inset, lane, lineHeight)
            (candidate as LanePlaceable).assignLane(top)
            if (fitsLane(candidate, lane, comment.atMs)) return lane
        }
        return -1
    }

    private fun fitsLane(candidate: BaseDanmaku, lane: Int, atMs: Long): Boolean {
        val candidateScroll = candidate.getType() == BaseDanmaku.TYPE_SCROLL_RL
        for (placed in active) {
            if (placed.lane != lane) continue
            val other = placed.item
            val otherEnd = other.getActualTime() + other.getDuration()
            if (otherEnd <= atMs) continue
            val otherScroll = other.getType() == BaseDanmaku.TYPE_SCROLL_RL
            if (!candidateScroll || !otherScroll) return false
            if (DanmakuUtils.willHitInDuration(displayer, other, candidate, candidate.getDuration(), atMs)) {
                return false
            }
            val rect = other.getRectAtTime(displayer, atMs) ?: return false
            if (rect[2] > width - DanmuDfmPolicy.scrollGapPx(width)) return false
        }
        return true
    }

    private fun prune(now: Long) {
        val iterator = active.iterator()
        while (iterator.hasNext()) {
            val item = iterator.next().item
            if (item.getActualTime() + item.getDuration() <= now) {
                item.setVisibility(false)
                displayer.recycle(item)
                iterator.remove()
            }
        }
    }

    private companion object {
        const val ALPHA = 212
    }
}
