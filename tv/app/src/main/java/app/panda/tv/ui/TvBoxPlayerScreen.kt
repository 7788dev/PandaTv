package app.panda.tv.ui

import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.view.Gravity
import android.view.KeyEvent
import android.view.SurfaceView
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem as Media3Item
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.hls.HlsMediaSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import app.panda.tv.model.Copy
import app.panda.tv.model.Rules
import app.panda.tv.tvbox.TvBoxPlayLine
import app.panda.tv.tvbox.TvBoxSite
import app.panda.tv.tvbox.TvBoxVod
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Direct Media3 ExoPlayer screen for TVBox custom routes, cloud drive streams, and local
 * `127.0.0.1:9978/proxy` spider streams with custom HTTP header propagation.
 */
@OptIn(UnstableApi::class)
class TvBoxPlayerScreen(
    ctx: Context,
    nav: Navigator,
    private val site: TvBoxSite,
    private val vod: TvBoxVod,
    private val lines: List<TvBoxPlayLine>,
    initialLineIndex: Int,
    initialEpisodeIndex: Int,
) : Screen(ctx, nav) {
    override val showTopBar = false

    private val m = Theme.metrics(ctx)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var lineIdx = initialLineIndex.coerceIn(0, (lines.size - 1).coerceAtLeast(0))
    private var epIdx = initialEpisodeIndex.coerceAtLeast(0)
    private var player: ExoPlayer? = null
    private var resolveJob: Job? = null
    private var hudJob: Job? = null
    private var progressJob: Job? = null

    private val root = FrameLayout(ctx).apply {
        setBackgroundColor(Color.BLACK)
        keepScreenOn = true
    }
    private val surfaceView = SurfaceView(ctx)
    private val spinner = ProgressBar(ctx).apply {
        indeterminateTintList = android.content.res.ColorStateList.valueOf(Theme.BAMBOO_400)
    }
    private val titleTv = Theme.label(ctx, vod.name, sp = 19f, color = Theme.PAPER_100, bold = true, maxLines = 1)
    private val subTv = Theme.label(ctx, "", sp = 13f, color = Theme.PAPER_70, maxLines = 1)
    private val timeTv = Theme.label(ctx, "00:00 / 00:00", sp = 13.5f, color = Theme.PAPER_100)
    private val playPauseBtn = Theme.pillButton(ctx, Copy.Player.PAUSE, primary = true, icon = TvIcon.PAUSE, padH = 16, padV = 8, sp = 13.5f)
    private val nextBtn = Theme.pillButton(ctx, Copy.Player.NEXT, icon = TvIcon.NEXT, padH = 14, padV = 8, sp = 13.5f)
    private val switchLineBtn = Theme.pillButton(ctx, "切换线路", icon = TvIcon.LINE, padH = 14, padV = 8, sp = 13.5f)
    private val hudWrap = FrameLayout(ctx)

    override val view: View get() = root

    init {
        buildUi()
    }

    override fun onShown() {
        startCurrentEpisode()
    }

    override fun onHidden() {
        player?.pause()
    }

    override fun onDestroy() {
        resolveJob?.cancel()
        hudJob?.cancel()
        progressJob?.cancel()
        player?.release()
        player = null
        scope.cancel()
    }

    override fun dispatchRemoteKey(event: KeyEvent): Boolean {
        if (event.action != KeyEvent.ACTION_DOWN) return false
        when (event.keyCode) {
            KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE -> {
                if (hudWrap.visibility != View.VISIBLE) {
                    togglePlayPause()
                    showHud()
                    return true
                }
            }
            KeyEvent.KEYCODE_DPAD_LEFT -> if (hudWrap.visibility != View.VISIBLE) {
                seekBy(-15_000L)
                showHud()
                return true
            }
            KeyEvent.KEYCODE_DPAD_RIGHT -> if (hudWrap.visibility != View.VISIBLE) {
                seekBy(15_000L)
                showHud()
                return true
            }
            KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_MENU -> {
                if (hudWrap.visibility != View.VISIBLE) {
                    showHud()
                    return true
                }
            }
        }
        return false
    }

    private fun buildUi() {
        root.addView(surfaceView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER))
        root.addView(spinner, FrameLayout.LayoutParams(Theme.dp(ctx, 42), Theme.dp(ctx, 42), Gravity.CENTER))

        val topBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(m.pageH, m.safeV, m.pageH, Theme.dp(ctx, 18))
            background = GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, intArrayOf(0xE00E0D0B.toInt(), Color.TRANSPARENT))
            addView(titleTv)
            addView(subTv)
        }
        hudWrap.addView(topBar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.TOP))

        val bottomBar = LinearLayout(ctx).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(m.pageH, Theme.dp(ctx, 18), m.pageH, m.safeV)
            background = GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, intArrayOf(0xEB0E0D0B.toInt(), Color.TRANSPARENT))
        }
        playPauseBtn.setOnClickListener { togglePlayPause(); showHud() }
        nextBtn.setOnClickListener { playNextEpisode() }
        switchLineBtn.setOnClickListener {
            if (lines.size > 1) {
                lineIdx = (lineIdx + 1) % lines.size
                epIdx = epIdx.coerceIn(0, (lines[lineIdx].episodes.size - 1).coerceAtLeast(0))
                startCurrentEpisode()
            } else {
                nav.toast("当前仅有一条线路")
            }
        }
        val backBtn = Theme.pillButton(ctx, Copy.Action.BACK, icon = TvIcon.BACK, padH = 14, padV = 8, sp = 13.5f).apply {
            setOnClickListener { nav.back() }
        }
        for (btn in listOf(playPauseBtn, nextBtn, switchLineBtn)) {
            btn.layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                rightMargin = Theme.dp(ctx, 10)
            }
            bottomBar.addView(btn)
        }
        bottomBar.addView(backBtn)
        bottomBar.addView(View(ctx).apply { layoutParams = LinearLayout.LayoutParams(0, 1, 1f) })
        bottomBar.addView(timeTv)
        hudWrap.addView(bottomBar, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.BOTTOM))
        root.addView(hudWrap, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private fun startCurrentEpisode() {
        val line = lines.getOrNull(lineIdx) ?: return
        val episode = line.episodes.getOrNull(epIdx) ?: return
        subTv.text = "${site.name} · ${line.flag} · ${episode.name}"
        spinner.visibility = View.VISIBLE
        showHud()

        resolveJob?.cancel()
        resolveJob = scope.launch {
            try {
                val resolved = withContext(Dispatchers.IO) {
                    nav.app.tvBox.ensureLanServerStarted()
                    nav.app.tvBox.runtime.play(site, line.flag, episode.url)
                }
                if (resolved.url.isBlank()) {
                    nav.toast("解析播放地址失败，可尝试切换其他线路")
                    spinner.visibility = View.GONE
                    return@launch
                }
                attachMedia(resolved.url, resolved.headers)
            } catch (c: CancellationException) {
                throw c
            } catch (e: Exception) {
                spinner.visibility = View.GONE
                nav.toast("播放解析失败：${e.message ?: "请切换线路"}")
            }
        }
    }

    private fun attachMedia(url: String, headers: Map<String, String>) {
        player?.release()
        val ua = headers.entries.firstOrNull { it.key.equals("User-Agent", true) }?.value
            ?: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36"
        val httpFactory = DefaultHttpDataSource.Factory()
            .setUserAgent(ua)
            .setAllowCrossProtocolRedirects(true)
            .setConnectTimeoutMs(15_000)
            .setReadTimeoutMs(25_000)
        if (headers.isNotEmpty()) {
            httpFactory.setDefaultRequestProperties(headers)
        }
        val mediaItem = Media3Item.fromUri(Uri.parse(url))
        val mediaSource = if (url.contains(".m3u8", ignoreCase = true)) {
            HlsMediaSource.Factory(httpFactory).createMediaSource(mediaItem)
        } else {
            DefaultMediaSourceFactory(httpFactory).createMediaSource(mediaItem)
        }
        val exo = ExoPlayer.Builder(ctx).build().apply {
            setVideoSurfaceView(surfaceView)
            addListener(object : Player.Listener {
                override fun onPlaybackStateChanged(state: Int) {
                    spinner.visibility = if (state == Player.STATE_BUFFERING) View.VISIBLE else View.GONE
                    if (state == Player.STATE_ENDED) playNextEpisode()
                }
                override fun onPlayerError(error: PlaybackException) {
                    spinner.visibility = View.GONE
                    nav.toast("播放出错：${error.errorCodeName}")
                }
            })
            setMediaSource(mediaSource)
            playWhenReady = true
            prepare()
        }
        player = exo
        startProgressLoop()
    }

    private fun startProgressLoop() {
        progressJob?.cancel()
        progressJob = scope.launch {
            while (isActive) {
                val p = player
                if (p != null) {
                    val pos = (p.currentPosition.coerceAtLeast(0L) / 1000.0)
                    val dur = (p.duration.coerceAtLeast(0L) / 1000.0)
                    timeTv.text = "${Rules.clock(pos)} / ${Rules.clock(dur)}"
                }
                delay(500L)
            }
        }
    }

    private fun togglePlayPause() {
        val p = player ?: return
        if (p.isPlaying) p.pause() else p.play()
    }

    private fun seekBy(deltaMs: Long) {
        val p = player ?: return
        val target = (p.currentPosition + deltaMs).coerceAtLeast(0L)
        p.seekTo(target)
    }

    private fun playNextEpisode() {
        val line = lines.getOrNull(lineIdx) ?: return
        if (epIdx + 1 < line.episodes.size) {
            epIdx++
            startCurrentEpisode()
        } else {
            nav.toast("已是最后一集")
        }
    }

    private fun showHud() {
        hudWrap.visibility = View.VISIBLE
        playPauseBtn.requestFocus()
        hudJob?.cancel()
        hudJob = scope.launch {
            delay(4500L)
            if (player?.isPlaying == true) hudWrap.visibility = View.GONE
        }
    }
}
