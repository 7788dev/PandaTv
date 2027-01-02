package app.panda.tv.ui

import app.panda.tv.tvbox.LiveChannel
import app.panda.tv.tvbox.ParsedLivePlaylist

internal data class LiveRow(val group: String?, val channels: List<LiveChannel>, val index: Int)

internal fun ParsedLivePlaylist.liveRow(group: String?, preferredId: String?, watchedId: String?): LiveRow {
    val watched = watchedId?.takeIf { id -> channels.any { it.id == id } }
    val selected = groups.firstOrNull { it.name == group && it.channels.isNotEmpty() }
        ?.takeIf { entry -> watched == null || entry.channels.any { it.id == watched } }
    val entries = selected?.channels ?: channels
    val wanted = watched ?: preferredId
    return LiveRow(selected?.name, entries, entries.indexOfFirst { it.id == wanted }.coerceAtLeast(0))
}
