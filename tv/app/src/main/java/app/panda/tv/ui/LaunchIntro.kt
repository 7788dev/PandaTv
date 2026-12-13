package app.panda.tv.ui

import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.media.AudioAttributes
import android.media.SoundPool
import android.os.SystemClock
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.widget.FrameLayout
import app.panda.tv.R
import app.panda.tv.model.Copy

/** A short foreground-only ident. The home screen loads underneath it. */
internal class LaunchIntro(ctx: Context, private val dismiss: () -> Unit) : FrameLayout(ctx) {
    private val unit = Theme.unit(ctx)
    private val minimal = TvMotion.isConstrained(ctx)
    private val logo = PandaLogoView(ctx)
    private val wordClip = Rect()
    private val wordmark = Theme.label(ctx, Copy.App.NAME, color = Theme.PAPER_50, bold = true).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_PX, 49f * unit)
        letterSpacing = .035f
    }
    private val rim = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeCap = Paint.Cap.ROUND
        color = Theme.BAMBOO_300
    }
    private val halo = Paint().apply {
        shader = RadialGradient(0f, 0f, 1f, 0xFF327D60.toInt(), 0x00327D60, Shader.TileMode.CLAMP)
    }
    private val head = RectF(-25f, -18.5f, 25f, 26.5f)
    private val leftEar = RectF(-26f, -25f, -7f, -6f)
    private val rightEar = RectF(7f, -25f, 26f, -6f)
    private var startedAt = 0L
    private var sound: SoundPool? = null
    private var sample = 0
    private val finish = Runnable { dismiss() }

    init {
        setBackgroundColor(Theme.INK_950)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        setOnClickListener { dismiss() }
        isFocusable = false
        val size = Theme.dp(ctx, 84)
        addView(logo, LayoutParams(size, size, Gravity.CENTER))
        addView(wordmark, LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT, Gravity.CENTER))
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        if (!soundEnabled(context)) return
        runCatching {
            val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
            val pool = SoundPool.Builder().setMaxStreams(1).setAudioAttributes(attributes).build()
            sound = pool
            pool.setOnLoadCompleteListener { source, id, status ->
                if (status == 0 && source === sound) {
                    sample = id
                    if (startedAt != 0L && SystemClock.uptimeMillis() - startedAt < 140L) playSound()
                }
            }
            pool.load(context, R.raw.panda_intro, 1)
        }
    }

    private fun playSound() {
        if (sample != 0) sound?.play(sample, .67f, .67f, 1, 0, 1f)
    }

    override fun onDetachedFromWindow() {
        removeCallbacks(finish)
        sound?.release()
        sound = null
        super.onDetachedFromWindow()
    }

    override fun dispatchDraw(canvas: Canvas) {
        val now = SystemClock.uptimeMillis()
        if (startedAt == 0L) {
            startedAt = now
            playSound()
            postDelayed(finish, 1660L)
        }
        val ms = (now - startedAt).toFloat()
        val spread = if (minimal) 1f else ease(ms, 375f, 925f)
        val reveal = if (minimal) 1f else ease(ms, 220f, 550f)
        val offset = (wordmark.width / 2f + 5f * unit) * spread
        val scale = 1f + .14f * (1f - spread)
        logo.translationX = -offset
        logo.alpha = reveal
        logo.scaleX = scale
        logo.scaleY = scale
        wordmark.alpha = if (minimal) 1f else ease(ms, 490f, 900f)
        wordmark.translationX = (47f + 18f * (1f - spread)) * unit
        val rightEdge = logo.width * .5f * scale - offset
        val clipStart = (wordmark.width / 2f - wordmark.translationX + rightEdge).toInt().coerceAtLeast(0)
        wordClip.set(clipStart, 0, wordmark.width, wordmark.height)
        wordmark.clipBounds = wordClip
        wordmark.translationY = -2f * unit
        alpha = 1f - ease(ms, 1370f, 1650f)
        if (!minimal) {
            canvas.save()
            canvas.translate(width / 2f - offset, height / 2f)
            canvas.save()
            canvas.scale((80f + 230f * spread) * unit, (70f + 95f * spread) * unit)
            halo.alpha = (92f * ease(ms, 0f, 370f) * (1f - .87f * spread)).toInt()
            canvas.drawCircle(0f, 0f, 1f, halo)
            canvas.restore()
            if (reveal < 1f) {
                val artScale = scale * logo.width / 64f
                canvas.scale(artScale, artScale)
                val sweep = ease(ms, 0f, 420f)
                rim.alpha = (255f * (1f - reveal)).toInt()
                rim.strokeWidth = 1.35f
                canvas.drawArc(head, 90f, 180f * sweep, false, rim)
                canvas.drawArc(head, 90f, -180f * sweep, false, rim)
                rim.strokeWidth = 2.5f
                canvas.drawArc(leftEar, 160f, 176f * ease(ms, 75f, 350f), false, rim)
                canvas.drawArc(rightEar, 20f, -176f * ease(ms, 75f, 350f), false, rim)
            }
            canvas.restore()
        }
        super.dispatchDraw(canvas)
        when {
            ms < 925f && !minimal -> postInvalidateOnAnimation()
            ms < 1370f -> postInvalidateDelayed((1370f - ms).toLong())
            ms < 1650f -> postInvalidateOnAnimation()
        }
    }

    private fun ease(ms: Float, start: Float, end: Float): Float {
        val t = ((ms - start) / (end - start)).coerceIn(0f, 1f)
        return t * t * (3f - 2f * t)
    }

    companion object {
        fun enabled(ctx: Context) = Settings.Global.getFloat(ctx.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) > 0f

        private fun prefs(ctx: Context) = ctx.getSharedPreferences("tv-launch", Context.MODE_PRIVATE)

        fun soundEnabled(ctx: Context) = prefs(ctx).getBoolean("sound", true)

        fun setSoundEnabled(ctx: Context, enabled: Boolean) {
            prefs(ctx).edit().putBoolean("sound", enabled).apply()
        }
    }
}
