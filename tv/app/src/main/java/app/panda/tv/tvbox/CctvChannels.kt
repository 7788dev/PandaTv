package app.panda.tv.tvbox

/** Curated from best-fan/iptv-sources cn_cctv.m3u8. Keep channel IDs independent of distributors. */
internal object CctvChannels {
    const val ID = "builtin-cctv"
    private val stations = listOf(
        "综合" to "综合资讯", "财经" to "综合资讯", "综艺" to "影视文艺", "中文国际" to "综合资讯",
        "体育" to "体育赛事", "电影" to "影视文艺", "国防军事" to "综合资讯", "电视剧" to "影视文艺",
        "纪录" to "科教人文", "科教" to "科教人文", "戏曲" to "影视文艺", "社会与法" to "综合资讯",
        "新闻" to "综合资讯", "少儿" to "科教人文", "音乐" to "影视文艺", "奥林匹克" to "体育赛事",
        "农业农村" to "科教人文",
    )
    private val secondFeed = setOf(5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 17)

    val playlist = LivePlaylistParser.fromChannels(stations.mapIndexed { index, (name, group) ->
        val number = index + 1
        val lines = buildList {
            if (number !in setOf(5, 6, 16)) {
                val path = "G_CCTV-$number-HQ"
                add(LiveStreamLine("http://shangyan-livod-cdn.cmsrict.com/gitv_live/$path/$path.m3u8", "高清"))
            }
            if (number in secondFeed) {
                add(LiveStreamLine("http://122.136.195.178:8085/hls/$number/index.m3u8", "高码率"))
            }
        }
        val guideId = when (number) {
            9 -> "cctvjilu"
            14 -> "cctvchild"
            else -> "cctv$number"
        }
        LiveChannel("cctv-$number", "CCTV-$number $name", group, number = number, tvgId = guideId, lines = lines)
    }, "builtin")
    val source = LiveSourceEntry(ID, "央视频道", kind = "builtin", channelCount = playlist.channelCount,
        groupCount = playlist.groupCount, updatedAt = 0L)
}
