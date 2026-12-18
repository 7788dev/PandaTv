package app.panda.tv

import app.panda.tv.model.LiveRenderMode
import app.panda.tv.model.StateAction
import app.panda.tv.state.UserStore
import org.junit.Assert.assertEquals
import org.junit.Test
import java.io.File
import java.nio.file.Files

class LiveRenderModeTest {
    @Test
    fun `existing files and unknown values keep the original surface renderer`() {
        val dir = Files.createTempDirectory("panda-live-render-").toFile()
        try {
            val missing = File(dir, "missing.json")
            missing.writeText("""{"favorites":[],"history":[],"searches":[],"settings":{}}""")
            assertEquals(LiveRenderMode.SURFACE_VIEW, UserStore(missing).get().settings.liveRenderMode)

            val invalid = File(dir, "invalid.json")
            invalid.writeText("""{"favorites":[],"history":[],"searches":[],"settings":{"liveRenderMode":"future"}}""")
            assertEquals(LiveRenderMode.SURFACE_VIEW, UserStore(invalid).get().settings.liveRenderMode)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `texture view choice persists across restarts and other setting updates`() {
        val dir = Files.createTempDirectory("panda-live-render-").toFile()
        try {
            val file = File(dir, "user-state.json")
            val store = UserStore(file)
            assertEquals(LiveRenderMode.SURFACE_VIEW, store.get().settings.liveRenderMode)

            store.dispatch(StateAction.UpdateSettings(liveRenderMode = LiveRenderMode.TEXTURE_VIEW))
            store.dispatch(StateAction.UpdateSettings(autoNext = false))

            val restored = UserStore(file).get().settings
            assertEquals(LiveRenderMode.TEXTURE_VIEW, restored.liveRenderMode)
            assertEquals(false, restored.autoNext)
            assertEquals(LiveRenderMode.TEXTURE_VIEW, LiveRenderMode.fromWire("texture"))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun `settings toggle cycles from the default to texture view and back`() {
        assertEquals("默认（SurfaceView）", LiveRenderMode.SURFACE_VIEW.label)
        assertEquals("TextureView（兼容）", LiveRenderMode.TEXTURE_VIEW.label)
        assertEquals(LiveRenderMode.TEXTURE_VIEW, LiveRenderMode.SURFACE_VIEW.next())
        assertEquals(LiveRenderMode.SURFACE_VIEW, LiveRenderMode.TEXTURE_VIEW.next())
        assertEquals(null, LiveRenderMode.fromWire(null))
    }
}
