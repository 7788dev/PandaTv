package app.panda.tv.ui

import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import app.panda.tv.model.Copy
import app.panda.tv.model.MediaType
import app.panda.tv.model.Rules

internal class ChannelMenu(
    ctx: MainActivity,
    initial: MediaType,
    focusNavigation: () -> Unit,
    close: () -> Unit,
    select: (MediaType) -> Unit,
) : FrameLayout(ctx) {
    private val row = LinearLayout(ctx)
    private var highlighted = initial
    private val art = FixedSizeImageView(ctx).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
    private val heading = Theme.label(ctx, sp = 13f, color = Theme.BAMBOO_300, bold = true)
    private val title = Theme.label(ctx, sp = 32f, color = Theme.PAPER_50, bold = true, maxLines = 2)
    private val description = Theme.label(ctx, sp = 14f, color = Theme.PAPER_70)
    private val previews = MediaType.entries.associateWith { ctx.app.douban.channelPreview(it) }
    private val images = ctx.app.images
    private val metrics = Theme.metrics(ctx)
    private val artWidth = (metrics.screenW * .75f).toInt()
    private val artHeight = Theme.dp(ctx, 296)
    private val covers = mutableListOf<ImageView>()

    init {
        val gap = Theme.dp(ctx, 16)
        val types = MediaType.entries
        val width = (metrics.innerW - gap * (types.size - 1)) / types.size
        val height = minOf(width * 9 / 16, Theme.dp(ctx, 92))
        setBackgroundColor(Theme.INK_950)
        setOnClickListener { close() }
        isFocusable = false
        row.clipChildren = false
        row.clipToPadding = false
        val backdrop = FrameLayout(ctx)
        addView(backdrop, LayoutParams(artWidth, artHeight, Gravity.END))
        backdrop.addView(art, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        backdrop.addView(View(ctx).apply {
            background = GradientDrawable(GradientDrawable.Orientation.LEFT_RIGHT,
                intArrayOf(Theme.INK_950, 0xC90E0D0B.toInt(), 0x290E0D0B, Color.TRANSPARENT))
        }, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        backdrop.addView(View(ctx).apply {
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                intArrayOf(Theme.INK_950, 0x150E0D0B, Color.TRANSPARENT, Color.TRANSPARENT, 0x820E0D0B.toInt(), Theme.INK_950))
        }, LayoutParams(MATCH_PARENT, MATCH_PARENT))
        val copy = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            addView(heading)
            addView(title, LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply {
                topMargin = Theme.dp(ctx, 7)
                bottomMargin = Theme.dp(ctx, 11)
            })
            addView(description)
        }
        addView(copy, LayoutParams((metrics.innerW * .53f).toInt(), artHeight).apply { leftMargin = metrics.pageH })
        row.setPadding(gap, gap, gap, gap)
        addView(row, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply {
            bottomMargin = (metrics.safeV - gap).coerceAtLeast(0)
        })
        for ((index, type) in types.withIndex()) {
            val card = FrameLayout(ctx).apply {
                isFocusable = true
                isFocusableInTouchMode = true
                setOnClickListener { select(type) }
                setOnKeyListener { _, code, event ->
                    if (event.action != KeyEvent.ACTION_DOWN) return@setOnKeyListener false
                    when (code) {
                        KeyEvent.KEYCODE_DPAD_UP -> focusNavigation()
                        KeyEvent.KEYCODE_DPAD_DOWN -> Unit
                        KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> {
                            val next = index + if (code == KeyEvent.KEYCODE_DPAD_LEFT) -1 else 1
                            if (next in types.indices || event.repeatCount == 0) {
                                row.getChildAt((next + types.size) % types.size).requestFocus()
                            }
                        }
                        else -> return@setOnKeyListener false
                    }
                    true
                }
            }
            row.addView(card, LinearLayout.LayoutParams(width, WRAP_CONTENT).apply { if (index > 0) leftMargin = gap })
            val frame = FrameLayout(ctx).apply {
                background = Theme.box(Theme.INK_800, radiusDp = 9, ctx = ctx)
                clipToOutline = true
            }
            card.addView(frame, LayoutParams(MATCH_PARENT, height))
            val image = FixedSizeImageView(ctx).apply { scaleType = ImageView.ScaleType.CENTER_CROP }
            covers.add(image)
            frame.addView(image, LayoutParams(MATCH_PARENT, MATCH_PARENT))
            val item = previews[type]
            images.load(image, item?.backdrop ?: item?.poster, width, height)
            val outline = View(ctx).apply {
                background = Theme.box(Color.TRANSPARENT, Theme.PAPER_50, radiusDp = 9, strokeDp = 2, ctx = ctx)
                visibility = View.INVISIBLE
            }
            frame.addView(outline, LayoutParams(MATCH_PARENT, MATCH_PARENT))
            val label = Theme.label(ctx, Copy.Nav.of(type), sp = 16f, color = Theme.PAPER_70, bold = true)
            card.addView(label, LayoutParams(WRAP_CONTENT, WRAP_CONTENT, Gravity.CENTER_HORIZONTAL).apply {
                topMargin = height + Theme.dp(ctx, 10)
            })
            frame.alpha = .67f
            Theme.focusScale(card, 1.055f) { focused ->
                outline.visibility = if (focused) View.VISIBLE else View.INVISIBLE
                frame.alpha = if (focused) 1f else .67f
                label.setTextColor(if (focused) Theme.PAPER_50 else Theme.PAPER_70)
                if (focused) preview(type)
            }
        }
    }

    fun focusChannel() = row.getChildAt(highlighted.ordinal).requestFocus()

    private fun preview(type: MediaType) {
        highlighted = type
        val item = previews[type]
        heading.text = if (item != null) "${Copy.Nav.of(type)}精选" else ""
        title.text = item?.title ?: Copy.Nav.of(type)
        description.text = item?.let { Rules.metaParts(it, region = true).joinToString("  ·  ") }.orEmpty()
        if (item != null) images.loadBackdrop(art, item, artWidth, artHeight) else images.clear(art)
    }

    override fun onDetachedFromWindow() {
        images.clear(art)
        covers.forEach(images::clear)
        super.onDetachedFromWindow()
    }
}
