package app.panda.tv.ui

import kotlin.math.roundToInt

internal enum class PictureMode(val label: String) {
    ORIGINAL("原始比例"),
    CROP("裁切铺满"),
    FILL("调整比例");

    fun dimensions(width: Int, height: Int, videoWidth: Int, videoHeight: Int, pixelRatio: Float, zoomPercent: Int = 100, ratioIndex: Int = 0): Pair<Int, Int> {
        if (width <= 0 || height <= 0 || videoWidth <= 0 || videoHeight <= 0) return width to height
        val screen = width.toDouble() / height
        val ratio = pixelRatio.takeIf { it.isFinite() && it > 0 } ?: 1f
        val aspect = if (this != FILL) videoWidth.toDouble() * ratio / videoHeight else when (ratioIndex) {
            1 -> 16.0 / 9
            2 -> 4.0 / 3
            else -> screen
        }
        val crop = this == CROP
        val zoom = if (crop) zoomPercent.coerceIn(100, 150) / 100.0 else 1.0
        val fitWidth = (aspect >= screen) != crop
        val w = if (fitWidth) width.toDouble() else height * aspect
        val h = if (fitWidth) width / aspect else height.toDouble()
        return (w * zoom).roundToInt().coerceAtLeast(1) to (h * zoom).roundToInt().coerceAtLeast(1)
    }
}
