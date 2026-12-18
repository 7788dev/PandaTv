package app.panda.tv.model

enum class LiveRenderMode(val wire: String, val label: String) {
    SURFACE_VIEW("surface", "默认（SurfaceView）"),
    TEXTURE_VIEW("texture", "TextureView（兼容）");

    fun next(): LiveRenderMode = entries[(ordinal + 1) % entries.size]

    companion object {
        fun fromWire(value: String?): LiveRenderMode? = entries.firstOrNull { it.wire == value }
    }
}
