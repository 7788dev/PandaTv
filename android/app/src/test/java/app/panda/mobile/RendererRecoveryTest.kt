package app.panda.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RendererRecoveryTest {
    @Test
    fun restartsOncePerMinuteWithoutExtendingTheWaitOnRepeatedCrashes() {
        val recovery = RendererRecovery()
        assertTrue(recovery.allowAutomaticRestart(0L))
        assertFalse(recovery.allowAutomaticRestart(1L))
        assertFalse(recovery.allowAutomaticRestart(59_999L))
        assertTrue(recovery.allowAutomaticRestart(60_000L))
        assertFalse(recovery.allowAutomaticRestart(60_001L))
    }
}
