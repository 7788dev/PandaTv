package app.panda.tv.state

import app.panda.tv.model.FullscreenClock
import app.panda.tv.model.StateAction
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class FullscreenClockTest {
    @get:Rule val temp = TemporaryFolder()

    @Test fun cyclesWithTheRemoteAndPersistsEveryChoice() {
        val file = File(temp.root, "user-state.json")
        val store = UserStore(file)
        assertEquals(FullscreenClock.CONTROLS, store.get().settings.fullscreenClock)
        for (expected in listOf(FullscreenClock.ALWAYS, FullscreenClock.OFF, FullscreenClock.CONTROLS)) {
            store.dispatch(StateAction.UpdateSettings(fullscreenClock = store.get().settings.fullscreenClock.next()))
            assertEquals(expected, UserStore(file).get().settings.fullscreenClock)
        }
        file.writeText(file.readText().replace("\"controls\"", "\"unknown\""))
        assertEquals(FullscreenClock.CONTROLS, UserStore(file).get().settings.fullscreenClock)
    }
}
