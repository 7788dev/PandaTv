package app.panda.tv

import app.panda.tv.ui.PictureMode
import org.junit.Assert.assertEquals
import org.junit.Test

class PictureModeTest {
    @Test fun fitsStretchesCropsAndCorrectsAnamorphicVideo() {
        fun frame(mode: PictureMode) = mode.dimensions(1920, 1080, 720, 576, 16f / 15)
        assertEquals(1440 to 1080, frame(PictureMode.ORIGINAL))
        assertEquals(1920 to 1080, frame(PictureMode.FILL))
        assertEquals(1440 to 1080, PictureMode.FILL.dimensions(1920, 1080, 1920, 1080, 1f, ratioIndex = 2))
        assertEquals(1440 to 810, PictureMode.FILL.dimensions(1440, 1080, 720, 576, 1f, ratioIndex = 1))
        assertEquals(1920 to 1440, frame(PictureMode.CROP))
        assertEquals(2400 to 1800, PictureMode.CROP.dimensions(1920, 1080, 720, 576, 16f / 15, 125))
        assertEquals(2880 to 1620, PictureMode.CROP.dimensions(1920, 1080, 1920, 1080, 1f, 200))
        assertEquals(1920 to 1080, PictureMode.ORIGINAL.dimensions(1920, 1080, 1920, 1080, 1f, 125))
        assertEquals(2560 to 1080, PictureMode.CROP.dimensions(1920, 1080, 2560, 1080, 1f))
        assertEquals(1280 to 720, PictureMode.ORIGINAL.dimensions(1280, 720, 0, 0, Float.NaN))
    }
}
