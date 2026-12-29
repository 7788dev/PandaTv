package app.panda.tv.ui

import app.panda.tv.model.Availability
import app.panda.tv.model.MediaItem
import app.panda.tv.model.MediaType
import app.panda.tv.model.Rules
import org.junit.Assert.*
import org.junit.Test

class PlayerLifecycleTest {
    private val series = MediaItem("db-1", "剧集", MediaType.TV, emptyList(), episodes = 3)

    @Test fun `background catalogue refresh cannot relabel a playing numeric episode`() {
        val partial = Availability(episodes = 3, episodeNumbers = listOf(1, 3)).applyTo(series)
        assertEquals(3, Rules.episodeToPlay(partial, 2))
        assertNull(refreshedPlayingEpisode(partial, 2, null))
        assertEquals(3, refreshedPlayingEpisode(partial, 3, null))
    }

    @Test fun `shorter and empty lists keep the existing episode until a compatible refresh`() {
        assertNull(refreshedPlayingEpisode(Availability(episodes = 2).applyTo(series), 3, null))
        assertNull(refreshedPlayingEpisode(Availability().applyTo(series), 3, null))
        assertNull(refreshedPlayingEpisode(Availability().applyTo(series), 1, null))
        assertEquals(3, refreshedPlayingEpisode(series, 3, null))
    }

    @Test fun `only the same stable key may remap a playing episode after a reorder`() {
        val updated = Availability(episodes = 3, episodeKeys = listOf("b", "a", "c")).applyTo(series)
        assertNull(refreshedPlayingEpisode(updated, 2, null))
        assertNull(refreshedPlayingEpisode(updated, 2, "removed"))
        assertNull(refreshedPlayingEpisode(series, 2, "b"))
        assertEquals(1, refreshedPlayingEpisode(updated, 2, "b"))
    }

    @Test fun `a paused startup retains only its remaining active budget`() {
        val budget = PlaybackStartupBudget()
        assertEquals(15000L, budget.resume(1000L))
        budget.pause(5000L)
        assertEquals(11000L, budget.resume(125000L))
        budget.pause(128000L)
        budget.pause(228000L)
        assertEquals(8000L, budget.resume(328000L))
        budget.pause(336000L)
        assertEquals(0L, budget.resume(400000L))
    }
    @Test fun `a finished or replaced startup cannot retain an old deadline`() {
        val budget = PlaybackStartupBudget()
        budget.resume(0)
        budget.finish()
        assertEquals(0L, budget.resume(100000))
        assertEquals(15000L, PlaybackStartupBudget().resume(100000))
    }
    @Test fun `a long pause or hidden screen does not make resumed buffering an immediate stall`() {
        var sample = PlaybackProgressSample(30000, 1000)
        sample = PlaybackProgressPolicy.observe(30000, 121000, sample, monitoring = false)
        sample = PlaybackProgressPolicy.observe(30000, 121001, sample)
        assertFalse(PlaybackProgressPolicy.isStalled(131000, sample))
        assertTrue("An actual stalled resume must still time out", PlaybackProgressPolicy.isStalled(141000, sample))
        sample = PlaybackProgressPolicy.observe(30100, 141001, sample)
        assertFalse(PlaybackProgressPolicy.isStalled(141002, sample))
    }
}
