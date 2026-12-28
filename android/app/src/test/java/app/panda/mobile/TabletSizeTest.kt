package app.panda.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TabletSizeTest {
    @Test fun tabletRotationSurvivesIncreasedDisplaySize() {
        assertTrue(isTabletSize(1440, 360, 360))
        assertTrue(isTabletSize(1440, 400, 360))
        assertTrue(isTabletSize(1200, 320, 320))
        assertTrue(isTabletSize(1200, 320, 400))
    }

    @Test fun compactDevicesRetainPortraitMode() {
        assertFalse(isTabletSize(1080, 420, 420))
        assertFalse(isTabletSize(1440, 560, 560))
        assertFalse(isTabletSize(1199, 320, 320))
        assertFalse(isTabletSize(1080, 420, 0))
    }
}
