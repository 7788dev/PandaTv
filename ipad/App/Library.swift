import Foundation
import Combine

struct WatchEntry: Codable, Identifiable {
    let subject: Subject
    let episode: Int
    let label: String
    let seconds, duration: Double
    let finished: Bool
    var mediaKey: String?
    var hasNextEpisode: Bool?
    var id: String { subject.id }
    var fraction: Double { duration > 0 ? min(1, max(0, seconds / duration)) : 0 }
    var canContinue: Bool {
        guard finished else { return true }
        guard subject.kind != "movie" else { return false }
        if let more = hasNextEpisode { return more }
        return subject.expectedEpisodes.flatMap { $0 > 0 ? episode < $0 : nil } ?? true
    }
    var needsContinuationCheck: Bool { finished && hasNextEpisode == nil && (subject.expectedEpisodes ?? 0) <= 0 }
    var continueDetail: String {
        if needsContinuationCheck { return "\(label) · 查看后续集数" }
        return finished ? "\(label) · 播放下一集" : detail
    }

    func watched(in episodes: [PlayEpisode]) -> PlayEpisode? {
        if let mediaKey = mediaKey { return episodes.first { $0.id == mediaKey } }
        if let named = episodes.first(where: { $0.id == label }) { return named }
        // Older short catalogues stored explicit counters verbatim and the row position separately.
        if let number = Sources.explicitEpisodeNumber(label),
           let numbered = episodes.first(where: { $0.number == number && $0.title == "第 \(number) 集" }) { return numbered }
        // Older snapshots gave unnamed streams a generated number as their only label.
        return episodes.first { $0.mediaKey != nil && $0.number == episode && $0.title == label }
    }

    func playbackTarget(in episodes: [PlayEpisode], complete: Bool) -> PlayEpisode? {
        if let current = watched(in: episodes) {
            if !finished { return current }
            let next = episodes.first { $0.number > current.number }
            if !complete && next?.number != current.number + 1 { return nil }
            return next ?? current
        }
        guard complete else { return nil }
        let preferred = Sources.explicitEpisodeNumber(label) ?? episode
        return episodes.first { $0.number >= preferred } ?? episodes.last
    }

    var detail: String {
        let time = String(format: "%d:%02d", Int(seconds) / 60, Int(seconds) % 60)
        return label + " · " + (finished ? "已看完" : time)
    }
}

@MainActor
final class Library: ObservableObject {
    private struct Snapshot: Codable {
        var favorites: [Subject] = []
        var history: [WatchEntry] = []
        var queries: [String]?

        static func salvage(_ data: Data, backup: Snapshot) -> Snapshot {
            guard let fields = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return backup }
            func rows<T: Decodable>(_ key: String, fallback: [T]) -> [T] {
                guard let list = fields[key] as? [Any] else { return fallback }
                return list.compactMap { row in
                    guard let bytes = try? JSONSerialization.data(withJSONObject: row, options: .fragmentsAllowed) else { return nil }
                    return try? JSONDecoder().decode(T.self, from: bytes)
                }
            }
            return Snapshot(favorites: rows("favorites", fallback: backup.favorites),
                            history: rows("history", fallback: backup.history),
                            queries: rows("queries", fallback: backup.queries ?? []))
        }
    }
    private let defaults: UserDefaults
    private let key: String
    private var lastGoodData: Data?
    @Published private var state: Snapshot
    var favorites: [Subject] { state.favorites }
    var history: [WatchEntry] { state.history }
    var queries: [String] { state.queries ?? [] }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        #if DEBUG && targetEnvironment(simulator)
        key = "panda.ipad.library.v1" + (ProcessInfo.processInfo.environment["PANDA_TEST_LIBRARY"].map { "." + $0 } ?? "")
        #else
        key = "panda.ipad.library.v1"
        #endif
        if let data = defaults.data(forKey: key) {
            if let snapshot = try? JSONDecoder().decode(Snapshot.self, from: data) {
                state = snapshot
                lastGoodData = data
            } else {
                defaults.set(data, forKey: key + ".recovery")
                let backup = defaults.data(forKey: key + ".backup")
                let previous = backup.flatMap { try? JSONDecoder().decode(Snapshot.self, from: $0) }
                state = Snapshot.salvage(data, backup: previous ?? Snapshot())
                if previous != nil { lastGoodData = backup }
            }
        } else { state = Snapshot() }
    }

    func isFavorite(_ subject: Subject) -> Bool { favorites.contains { $0.id == subject.id } }
    func toggle(_ subject: Subject) {
        if isFavorite(subject) { state.favorites.removeAll { $0.id == subject.id } }
        else { state.favorites.insert(subject, at: 0) }
        save()
    }
    func removeHistory(_ id: String) {
        state.history.removeAll { $0.id == id }
        save()
    }
    func rememberQuery(_ input: String) {
        let query = String(input.trimmingCharacters(in: .whitespacesAndNewlines).prefix(100))
        guard !query.isEmpty else { return }
        state.queries = [query] + queries.filter { $0.caseInsensitiveCompare(query) != .orderedSame }.prefix(9)
        save()
    }
    func clearQueries() { state.queries = []; save() }
    func refreshContinuation(for id: String, episodes: [PlayEpisode], complete: Bool) {
        guard let index = state.history.firstIndex(where: { $0.id == id && $0.finished }),
              let watched = state.history[index].watched(in: episodes) else { return }
        let more = episodes.contains { $0.number > watched.number }
        guard (more || complete), state.history[index].hasNextEpisode != more else { return }
        state.history[index].hasNextEpisode = more
        save()
    }
    func record(_ entry: WatchEntry) {
        guard entry.finished || (entry.seconds.isFinite && entry.seconds >= 1),
              entry.duration.isFinite else { return }
        state.history = [entry] + state.history.filter { $0.id != entry.id }.prefix(199)
        save()
    }
    private func save() {
        guard let data = try? JSONEncoder().encode(state) else { return }
        defaults.set(lastGoodData ?? data, forKey: key + ".backup")
        defaults.set(data, forKey: key)
        lastGoodData = data
    }
}
