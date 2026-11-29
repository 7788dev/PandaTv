import XCTest
@testable import Panda

final class PandaTests: XCTestCase {
    private let row: JSONRow = ["id":"26647087", "type":"tv", "title":"三体", "year":"2023",
        "card_subtitle":"2023 / 中国大陆 / 剧情 科幻 / 杨磊"]

    func testCatalogAndPlaybackAgreeOnWorkAndEpisodes() throws {
        let subject = try XCTUnwrap(Subject(row))
        XCTAssertEqual(subject.region, "中国大陆")
        XCTAssertEqual(subject.channel, .tv)
        XCTAssertNil(Subject(row.merging(["genres":["情色"]]) { _, new in new }))
        let source = try XCTUnwrap(Sources.configured().first)
        let record: JSONRow = ["vod_name":"三体第一季", "vod_year":2023, "type_name":"国产剧", "vod_area":"大陆",
            "vod_play_from":"hls", "vod_play_url":"第02集$https://stream.example.org/2.m3u8#花絮$https://stream.example.org/b.mp4#第01集$https://stream.example.org/1.mp4#第01集$https://stream.example.org/mirror.mp4"]
        XCTAssertNil(Sources.match(subject, record: record.merging(["vod_area":"美国"]) { _, new in new }))
        XCTAssertNil(Sources.match(subject, record: record.merging(["type_name":"伦理片"]) { _, new in new }))
        let episodes = Sources.episodes(Sources.lines(record, subject: subject, source: source))
        XCTAssertEqual(episodes.map(\.number), [1, 2])
        XCTAssertEqual(episodes.map { $0.streams.count }, [2, 1])
    }

    func testSerialRangeKeepsUniqueNumberedEpisodesAlongsideExtras() throws {
        let subject = try XCTUnwrap(Subject(row.merging(["title":"三体年番", "aka":["三体 第11-20集"]]) { _, new in new }))
        let source = try XCTUnwrap(Sources.configured().first)
        let labels = (1...24).map { "第\($0)集" } + ["第12集", "第24集上", "导演剪辑版"]
        func episodes(_ labels: [String]) -> [PlayEpisode] {
            let playlist = labels.enumerated().map { "\($0.element)$https://stream.example.org/\($0.offset).mp4" }.joined(separator: "#")
            let record: JSONRow = ["vod_name":"三体", "type_name":"国产剧", "vod_year":2023, "vod_play_url":playlist]
            return Sources.episodes(Sources.lines(record, subject: subject, source: source))
        }
        let valid = episodes(labels)
        XCTAssertEqual(valid.map(\.number), [1, 3, 4, 5, 6, 7, 8, 9, 10])
        XCTAssertEqual(valid.first?.streams.first?.url.lastPathComponent, "10.mp4")
        XCTAssertTrue(episodes(["第11集", "导演剪辑版"]).isEmpty)
    }

    @MainActor func testDatedIssueKeepsItsMirrorsAndHistoryAfterCatalogueReorder() throws {
        let subject = try XCTUnwrap(Subject(row))
        let source = try XCTUnwrap(Sources.configured().first)
        func lines(_ prefix: String, _ dates: [String]) -> [Sources.Line] {
            let playlist = dates.map { "\($0)$https://stream.example.org/\(prefix)-\($0).mp4" }.joined(separator: "#")
            return Sources.lines(["vod_name":"三体", "type_name":"国产剧", "vod_year":2023, "vod_play_url":playlist], subject: subject, source: source)
        }
        let first = lines("a", ["20261126", "20261125"])
        let before = Sources.episodes(first)
        let current = try XCTUnwrap(before.first)
        let session = PlaybackSession(request: PlaybackRequest(subject: subject, episode: current, episodes: before, resume: 0), library: Library())
        let after = Sources.episodes(first + lines("b", ["20261127", "20261126", "20261125"]))
        session.updateStreams(after)
        XCTAssertEqual(session.episode.number, 2)
        XCTAssertEqual(session.episode.title, "20261126")
        XCTAssertEqual(Set(session.episode.streams.map { $0.url.lastPathComponent }), ["a-20261126.mp4", "b-20261126.mp4"])
        XCTAssertEqual(session.episode.streams[session.selected].url, current.streams[0].url)
        let saved = WatchEntry(subject: subject, episode: 1, label: current.title, seconds: 45, duration: 180, finished: false)
        XCTAssertEqual(saved.watched(in: after)?.number, 2)
        session.updateStreams([after[0]])
        XCTAssertEqual(session.episode.title, current.title)
    }

    func testInitialsWithDigitsUseTheBundledVocabulary() async {
        let hints = await TitleIndex.shared.hints("ＬＬＤＱ２")
        XCTAssertTrue(hints.contains("流浪地球2"))
        let invalid = await TitleIndex.shared.hints("2Q")
        XCTAssertTrue(invalid.isEmpty)
    }

    func testSparseExplicitNumbersAndMissingResumeTarget() throws {
        let subject = try XCTUnwrap(Subject(row))
        let source = try XCTUnwrap(Sources.configured().first)
        let record: JSONRow = ["vod_name":"三体", "vod_year":2023, "type_name":"国产剧",
            "vod_play_url":"EP42$https://media.example.org/b.mp4#第40集$https://media.example.org/a.mp4"]
        let episodes = Sources.episodes(Sources.lines(record, subject: subject, source: source))
        XCTAssertEqual(episodes.map(\.number), [40, 42])
        let legacy = WatchEntry(subject: subject, episode: 1, label: "第40集", seconds: 21, duration: 120, finished: false)
        let resume = try XCTUnwrap(PlaybackRequest.continuing(subject, episodes: episodes, history: legacy, complete: true))
        XCTAssertEqual(resume.episode.number, 40)
        XCTAssertEqual(resume.resume, 21)
        let missing = WatchEntry(subject: subject, episode: 41, label: "第 41 集", seconds: 53, duration: 120, finished: false)
        XCTAssertNil(PlaybackRequest.continuing(subject, episodes: episodes, history: missing, complete: false))
        let replacement = try XCTUnwrap(PlaybackRequest.continuing(subject, episodes: episodes, history: missing, complete: true))
        XCTAssertEqual(replacement.episode.number, 42)
        XCTAssertEqual(replacement.resume, 0)
    }

    @MainActor func testDamagedRowKeepsOtherLibraryEntriesAcrossWrites() throws {
        let domain = "panda.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: domain))
        defer { defaults.removePersistentDomain(forName: domain) }
        let key = "panda.ipad.library.v1"
        let subject = try XCTUnwrap(Subject(row))
        let lib = Library(defaults: defaults)
        lib.toggle(subject)
        lib.record(WatchEntry(subject: subject, episode: 2, label: "第 2 集", seconds: 45, duration: 180, finished: false))
        let bytes = try XCTUnwrap(defaults.data(forKey: key))
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: bytes) as? JSONRow)
        var history = try XCTUnwrap(object["history"] as? [JSONRow])
        history.insert(["episode":"broken"], at: 0)
        object["history"] = history
        let damaged = try JSONSerialization.data(withJSONObject: object)
        defaults.set(damaged, forKey: key)
        let restored = Library(defaults: defaults)
        restored.rememberQuery("三体")
        XCTAssertEqual(defaults.data(forKey: key + ".recovery"), damaged)
        let reopened = Library(defaults: defaults)
        XCTAssertTrue(reopened.isFavorite(subject))
        XCTAssertEqual(reopened.history.first?.seconds, 45)
        XCTAssertEqual(reopened.queries, ["三体"])
        reopened.rememberQuery("新片")
        defaults.set(Data("broken".utf8), forKey: key)
        let fromBackup = Library(defaults: defaults)
        XCTAssertTrue(fromBackup.isFavorite(subject))
        XCTAssertEqual(fromBackup.history.first?.episode, 2)
    }

    func testMixedChannelSortsAcrossFormatsAndPages() throws {
        func item(_ id: String, _ kind: String, _ date: String, _ rating: Double) throws -> Subject {
            try XCTUnwrap(Subject(row.merging(["id":id, "type":kind, "genres":["动画"], "year":String(date.prefix(4)),
                "pubdate":[date], "rating":["value":rating]]) { _, value in value }))
        }
        let tv = try item("1", "tv", "2023-03-01", 8)
        let movie = try item("2", "movie", "2023-09-01", 9)
        let later = try item("3", "tv", "2024-01-01", 7)
        let all = [tv, movie, tv, later]
        XCTAssertEqual(Catalog.channelItems(all, channel: .anime, sort: "S").map(\.id), ["2", "1", "3"])
        XCTAssertEqual(Catalog.channelItems(all, channel: .anime, sort: "R").map(\.id), ["3", "2", "1"])
        XCTAssertEqual(Catalog.channelItems(all, channel: .anime, sort: "U").map(\.id), ["1", "2", "3"])
    }

    @MainActor func testLibrarySurvivesRelaunch() throws {
        let domain = "panda.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: domain))
        defer { defaults.removePersistentDomain(forName: domain) }
        let subject = try XCTUnwrap(Subject(row))
        let library = Library(defaults: defaults)
        library.toggle(subject)
        library.record(WatchEntry(subject: subject, episode: 3, label: "第 3 集", seconds: 63, duration: 200, finished: false))
        let restored = Library(defaults: defaults)
        XCTAssertTrue(restored.isFavorite(subject))
        XCTAssertEqual(restored.history.first?.detail, "第 3 集 · 1:03")
        XCTAssertTrue(restored.queries.isEmpty)
        restored.rememberQuery("三体"); restored.rememberQuery("ST"); restored.rememberQuery("st")
        XCTAssertEqual(Library(defaults: defaults).queries, ["st", "三体"])
    }

    @MainActor func testContinuationHonorsKnownAvailabilityAndReadsLegacyHistory() throws {
        let subject = try XCTUnwrap(Subject(row.merging(["episodes_count":3]) { _, new in new }))
        var entry = WatchEntry(subject: subject, episode: 1, label: "第 1 集", seconds: 90, duration: 90, finished: true)
        let legacy = try JSONDecoder().decode(WatchEntry.self, from: JSONEncoder().encode(entry))
        XCTAssertTrue(legacy.canContinue)
        entry.hasNextEpisode = false
        XCTAssertFalse(entry.canContinue)
        entry.hasNextEpisode = true
        XCTAssertTrue(entry.canContinue)
        let domain = "panda.tests.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: domain))
        defer { defaults.removePersistentDomain(forName: domain) }
        let library = Library(defaults: defaults)
        library.record(legacy)
        let current = PlayEpisode(number: 1, title: entry.label, streams: [])
        library.refreshContinuation(for: subject.id, episodes: [current], complete: false)
        XCTAssertNil(library.history[0].hasNextEpisode)
        library.refreshContinuation(for: subject.id, episodes: [current], complete: true)
        XCTAssertFalse(library.history[0].canContinue)
        library.refreshContinuation(for: subject.id, episodes: [current, PlayEpisode(number: 3, title: "第 3 集", streams: [])], complete: true)
        XCTAssertTrue(Library(defaults: defaults).history[0].canContinue)
    }

    @MainActor func testPlayerGainAndLateArrivingMirrors() throws {
        let subject = try XCTUnwrap(Subject(row))
        let stream = Stream(url: URL(string: "https://a.example.org/v.m3u8")!, source: "A", priority: 1, weak: false)
        let mirror = Stream(url: URL(string: "https://b.example.org/v.m3u8")!, source: "B", priority: 2, weak: false)
        let episode = PlayEpisode(number: 1, title: "第 1 集", streams: [stream])
        let request = PlaybackRequest(subject: subject, episode: episode, episodes: [episode], resume: 0)
        let previous = UserDefaults.standard.object(forKey: "panda.ipad.playback.volume")
        defer { UserDefaults.standard.set(previous, forKey: "panda.ipad.playback.volume") }
        let session = PlaybackSession(request: request, library: Library())
        session.setVolume(0.35)
        XCTAssertEqual(session.player.volume, 0.35, accuracy: 0.001)
        session.toggleMute()
        XCTAssertEqual(session.player.volume, 0)
        session.toggleMute()
        XCTAssertEqual(session.player.volume, 0.35, accuracy: 0.001)
        session.updateStreams([PlayEpisode(number: 1, title: episode.title, streams: [mirror, stream])])
        XCTAssertEqual(session.episode.streams[session.selected].url, stream.url)
    }
}
