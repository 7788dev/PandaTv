package app.panda.tv.ui

import androidx.media3.common.Player

internal data class PlaybackProgressSample(val positionMs: Long, val advancedAtMs: Long)

internal object PlaybackProgressPolicy {
    const val STALL_TIMEOUT_MS = 20_000L
    private const val MIN_PROGRESS_MS = 80L
    private const val SEEK_RESET_MS = 1_000L

    // Background pauses keep their intent. An unplug or loss of audio focus
    // requires the viewer to resume even after re-entering the screen.
    fun audioInterrupted(playWhenReady: Boolean, reason: Int): Boolean =
        !playWhenReady && (reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_BECOMING_NOISY ||
            reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS)

    fun keepScreenOn(playWhenReady: Boolean, state: Int, suppression: Int): Boolean =
        playWhenReady && suppression == Player.PLAYBACK_SUPPRESSION_REASON_NONE &&
            (state == Player.STATE_READY || state == Player.STATE_BUFFERING)

    fun canPrepareNext(positionSec: Double, bufferedSec: Double, endSec: Double, speed: Double): Boolean {
        val remaining = endSec - positionSec
        if (remaining <= 0.0 || remaining > 90.0 || speed <= 0.0) return false
        return bufferedSec >= endSec - 0.05 || bufferedSec - positionSec >= 10.0 * speed
    }

    fun observe(positionMs: Long, nowMs: Long, previous: PlaybackProgressSample, monitoring: Boolean = true): PlaybackProgressSample {
        val position = positionMs.coerceAtLeast(0L)
        if (!monitoring) return PlaybackProgressSample(position, nowMs)
        val delta = position - previous.positionMs
        return when {
            delta >= MIN_PROGRESS_MS || delta <= -SEEK_RESET_MS -> PlaybackProgressSample(position, nowMs)
            // Keep the previous peak. A small correction and its rebound are not two new frames.
            else -> previous
        }
    }

    fun needsBufferRecovery(
        reason: String?,
        buffering: Boolean,
        alternatives: Boolean,
        sinceProgressMs: Long,
        refillWindowSec: Double,
    ): Boolean = when (reason) {
        "stalled" -> true
        "low-buffer" -> buffering && alternatives && sinceProgressMs >= refillWindowSec * 1000.0
        else -> false
    }

    fun isStalled(nowMs: Long, sample: PlaybackProgressSample): Boolean =
        nowMs - sample.advancedAtMs >= STALL_TIMEOUT_MS
}
