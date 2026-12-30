package app.panda.tv.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlaybackProgressPolicyTest {
    @Test
    fun nextEpisodeRespectsSkippedCreditsAndPlaybackSpeed() {
        assertFalse(PlaybackProgressPolicy.canPrepareNext(55.0, 100.0, 180.0, 2.0))
        assertFalse(PlaybackProgressPolicy.canPrepareNext(55.0, 60.0, 61.0, 2.0))
        assertTrue(PlaybackProgressPolicy.canPrepareNext(55.0, 60.0, 60.0, 2.0))
        assertTrue(PlaybackProgressPolicy.canPrepareNext(55.0, 75.0, 145.0, 2.0))
        assertFalse(PlaybackProgressPolicy.canPrepareNext(55.0, 75.0, 55.0, 2.0))
    }

    @Test
    fun clockCorrectionsAroundAStuckFrameDoNotPostponeRecovery() {
        var sample = PlaybackProgressSample(30_000L, 0L)
        for (second in 1L..20L) {
            val clock = if (second % 2 == 1L) 29_900L else 30_000L
            sample = PlaybackProgressPolicy.observe(clock, second * 1_000L, sample)
        }
        assertTrue(PlaybackProgressPolicy.isStalled(20_000L, sample))
        assertEquals(21_000L, PlaybackProgressPolicy.observe(30_100L, 21_000L, sample).advancedAtMs)
    }

    @Test
    fun lowBufferDoesNotInterruptAnAdvancingOrOnlySource() {
        assertFalse(PlaybackProgressPolicy.needsBufferRecovery("low-buffer", false, true, 6000, 5.0))
        assertFalse(PlaybackProgressPolicy.needsBufferRecovery("low-buffer", true, false, 6000, 5.0))
        assertFalse(PlaybackProgressPolicy.needsBufferRecovery("low-buffer", true, true, 1000, 5.0))
        assertTrue(PlaybackProgressPolicy.needsBufferRecovery("low-buffer", true, true, 6000, 5.0))
        assertTrue(PlaybackProgressPolicy.needsBufferRecovery("stalled", true, false, 20000, 5.0))
    }

    @Test
    fun `playing without any timeline movement reaches the stall deadline`() {
        var sample = PlaybackProgressSample(positionMs = 0L, advancedAtMs = 0L)
        sample = PlaybackProgressPolicy.observe(positionMs = 0L, nowMs = 19_999L, previous = sample)
        assertFalse(PlaybackProgressPolicy.isStalled(19_999L, sample))

        sample = PlaybackProgressPolicy.observe(positionMs = 0L, nowMs = 20_000L, previous = sample)
        assertTrue(PlaybackProgressPolicy.isStalled(20_000L, sample))
    }

    @Test
    fun `ongoing low speed playback refreshes progress at its actual timeline rate`() {
        var sample = PlaybackProgressSample(positionMs = 0L, advancedAtMs = 0L)
        sample = PlaybackProgressPolicy.observe(positionMs = 100L, nowMs = 10_000L, previous = sample)
        assertEquals(10_000L, sample.advancedAtMs)
        assertFalse(PlaybackProgressPolicy.isStalled(29_999L, sample))

        sample = PlaybackProgressPolicy.observe(positionMs = 200L, nowMs = 20_000L, previous = sample)
        assertEquals(20_000L, sample.advancedAtMs)
    }

    @Test
    fun `seek rewind reanchors the watched position and timeout`() {
        val afterRewind = PlaybackProgressPolicy.observe(
            positionMs = 5_000L,
            nowMs = 42_000L,
            previous = PlaybackProgressSample(positionMs = 67_000L, advancedAtMs = 40_000L),
        )

        assertEquals(5_000L, afterRewind.positionMs)
        assertEquals(42_000L, afterRewind.advancedAtMs)
        assertFalse(PlaybackProgressPolicy.isStalled(61_999L, afterRewind))
    }
}
