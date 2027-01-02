package app.panda.tv.playback

import app.panda.tv.model.MediaItem
import app.panda.tv.model.MediaType
import java.util.Calendar

internal object SeasonCatalogue {
    private val subject = Regex("""db-[1-9]\d{0,15}""")
    private val suffix = Regex("""(?:第[一二两三四五六七八九十\d]{1,3}季|season\d{1,2})$""")
    private val language = Regex("""(?:国语|普通话|英语|粤语|日语|韩语|泰语|双语)(?=版?[\s）)】]*$)""")
    private val completed = Regex("""(?:全|第)?\s*(\d{1,4})\s*[集话](?:全|完结|已完结)?""")
    private val leadingYear = Regex("""^\d+""")
    private val counter = Regex("""^(?:第?\d{1,4}[集话期回]|EP?\d{1,4}(?![a-z0-9_]))""", RegexOption.IGNORE_CASE)

    private data class Season(val number: Int, val language: String, val row: RawVod)

    private fun unqualifiedSeries(item: MediaItem, hints: WorkHints) =
        (item.type == MediaType.TV || item.type == MediaType.ANIME) && hints.single != true &&
            hints.totalEpisodes == null && item.totalEpisodes == null && item.year != null && subject.matches(item.id) &&
            hints.aliases.orEmpty().none { PlaybackMatchers.episodeRange(it) != null } &&
            PlaybackMatchers.titleKey(item.title).base == PlaybackMatchers.normalizedTitle(item.title)

    private fun seasonOf(item: MediaItem, row: RawVod): Season? {
        val title = row.vodName ?: return null
        if (row.vodId.isNullOrBlank() || PlaybackMatchers.classifySourceType(row.typeName.orEmpty()) != item.type ||
            !suffix.containsMatchIn(PlaybackMatchers.normalizedTitle(title))) return null
        val key = PlaybackMatchers.titleKey(title)
        if (key.base != PlaybackMatchers.normalizedTitle(item.title) || key.season !in 1..64) return null
        val audio = language.find(title)?.value.orEmpty()
        return Season(key.season, if (audio == "普通话") "国语" else audio, row)
    }

    fun hasSeasonRows(item: MediaItem, hints: WorkHints, rows: List<RawVod>) =
        unqualifiedSeries(item, hints) && rows.any { seasonOf(item, it) != null }

    fun partialSeries(item: MediaItem, hints: WorkHints, rows: List<RawVod>, row: RawVod, lines: List<Line>): Boolean {
        if (!unqualifiedSeries(item, hints)) return false
        if (seasonOf(item, row) != null && rows.any { (seasonOf(item, it)?.number ?: 0) > 1 }) return true
        return lines.all { line ->
            val plan = PlaybackMatchers.numbering(line)
            plan.numeric && 1 !in plan.byNumber
        }
    }

    private fun issuedCount(row: RawVod): Int? {
        val label = row.remarks?.trim() ?: return null
        if (label.startsWith("第") && !label.endsWith("完结")) return null
        return completed.matchEntire(label)?.groupValues?.get(1)?.toIntOrNull()
    }

    private fun seasonYear(row: RawVod?) = leadingYear.find(row?.vodYear.orEmpty().trim())?.value?.toIntOrNull()

    private fun seriesLines(item: MediaItem, row: RawVod, season: Int): List<Line> {
        val year = seasonYear(row) ?: return emptyList()
        if (row.vodPlayUrl.isNullOrBlank() || year < item.year!! || year > Calendar.getInstance().get(Calendar.YEAR) + 1 ||
            season == 1 && year != item.year ||
            PlaybackMatchers.matchRecord(item.copy(title = row.vodName!!, year = year), row) == null) return emptyList()
        val lines = PlaybackMatchers.parseLines(row.vodPlayFrom.orEmpty(), row.vodPlayUrl)
        val counts = lines.map { it to PlaybackMatchers.numbering(it) }
        val span = issuedCount(row) ?: counts.maxOfOrNull { it.second.count } ?: return emptyList()
        return counts.mapNotNull { (line, plan) ->
            line.takeIf { plan.numeric && plan.count == span && it.episodes.size == span }
        }
    }

    private fun offsetLines(lines: List<Line>, offset: Int): List<Line> {
        if (offset == 0) return lines
        return lines.map { line ->
            line.copy(episodes = line.episodes.map { episode ->
                val number = episode.number!! + offset
                episode.copy(number = number, title = "第${number}集")
            })
        }
    }

    fun joinedSeasons(item: MediaItem, hints: WorkHints, rows: List<RawVod>, source: PlaySource, rules: SourceRules): List<Candidate> {
        if (!unqualifiedSeries(item, hints)) return emptyList()
        val editions = rows.mapNotNull { seasonOf(item, it) }.groupBy { it.language }
        val result = ArrayList<Candidate>()
        for (edition in editions.values) {
            val seasons = edition.groupBy { it.number }.mapValues { (_, records) ->
                records.distinctBy { it.row.vodId }.singleOrNull()?.row
            }
            fun verified(number: Int) = seasons[number]?.vodDoubanId == item.id.removePrefix("db-")
            if (!verified(1) || seasons[2] == null) continue
            val parts = ArrayList<Candidate>()
            var offset = 0
            for (number in 1..seasons.size) {
                val row = seasons[number] ?: break
                if (parts.any { it.vodId == row.vodId }) break
                if (!verified(number)) {
                    if (!row.vodDoubanId.isNullOrEmpty() && row.vodDoubanId != "0") break
                    if (!verified(number - 1) || !verified(number + 1)) break
                    val before = seasonYear(seasons[number - 1]) ?: break
                    val after = seasonYear(seasons[number + 1]) ?: break
                    val year = seasonYear(row) ?: break
                    // Release dates can differ by one year even within a single catalogue.
                    if (year < before - 1 || year > after + 1) break
                }
                val lines = seriesLines(item, row, number)
                val count = lines.firstOrNull()?.episodes?.size ?: break
                if (offset + count > 10_000) break
                parts.add(Candidate(source, row.vodId!!, offsetLines(lines, offset),
                    PlaybackMatchers.titleKey(row.vodName!!).dubbed, weak = false, defaultRules = rules))
                offset += count
                if (issuedCount(row) != count) break
            }
            if (parts.size < 2 || parts.size != seasons.size || !verified(parts.size)) continue
            val counts = parts.map { it.lines.first().episodes.size }
            result.addAll(parts.map { it.copy(seasonCounts = counts) })
        }
        val span = result.maxOfOrNull { it.seasonCounts!!.sum() } ?: return emptyList()
        if (rows.any { row ->
            row.vodDoubanId == item.id.removePrefix("db-") && !row.vodName.isNullOrBlank() &&
                PlaybackMatchers.normalizedTitle(row.vodName) == PlaybackMatchers.normalizedTitle(item.title) &&
                PlaybackMatchers.classifySourceType(row.typeName.orEmpty()) == item.type &&
                seriesLines(item, row, 1).any { it.episodes.size > span }
        }) return emptyList()
        return result
    }

    fun longestSeasonCounts(items: List<Candidate>): List<Int>? =
        items.mapNotNull { it.seasonCounts }
            .maxWithOrNull(compareBy<List<Int>> { it.size }.thenBy { it.sum() }.thenComparator { left, right ->
                val first = left.indices.firstOrNull { left[it] != right[it] }
                if (first == null) 0 else left[first].compareTo(right[first])
            })

    fun consistentEditions(items: List<Candidate>, previous: List<Int>? = null): List<Candidate> {
        val compatible = if (previous == null) items else items.filter { it.seasonCounts?.take(previous.size) == previous }
        val best = longestSeasonCounts(compatible) ?: previous ?: return items
        val total = best.sum()
        return items.mapNotNull { entry ->
            val counts = entry.seasonCounts
            if (counts != null) return@mapNotNull entry.takeIf { best.take(counts.size) == counts }
            if (entry.weak) return@mapNotNull null
            val lines = entry.lines.filter { line ->
                val plan = PlaybackMatchers.numbering(line)
                plan.numeric && plan.count == line.episodes.size && (plan.count == total || plan.count == best.first())
            }
            if (lines.isEmpty()) null else if (lines.size == entry.lines.size) entry else entry.copy(lines = lines)
        }
    }

    fun orderedEpisodeLines(item: MediaItem, lines: List<Line>): List<Line> {
        if (item.type != MediaType.TV && item.type != MediaType.ANIME) return lines
        return lines.filter { line ->
            val entries = line.episodes
            if (entries.size < 20 || !PlaybackMatchers.numbering(line).titled) return@filter true
            if (entries.any { it.number != null || PlaybackMatchers.isTvBoxFileTitle(it.title) ||
                    PlaybackMatchers.issueKey(it.title).date != null || counter.containsMatchIn(it.title) }) return@filter true
            if (entries.all { it.title.first() in '0'..'9' || it.title.first() in '０'..'９' }) return@filter true
            if (entries.map { it.title.first() }.toSet().size < 4) return@filter true
            val increasing = (1 until entries.size).count { entries[it].title > entries[it - 1].title }
            increasing < (entries.size - 1) * 0.95
        }
    }
}
