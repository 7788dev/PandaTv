// A duration is usable for alignment only when every segment has a duration and a URI.
// An intervening program date still refers to the start of the pending segment.
export function hlsVodDuration(text: string, onTag?: (line: string, position: number) => void, onSegment?: (seconds: number) => void) {
  if (!text.includes('#EXT-X-ENDLIST')) return
  let ended = false, duration = 0, pending = 0
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    if (line === '#EXT-X-ENDLIST') ended = true
    else if (line.startsWith('#EXTINF:')) {
      if (pending) return
      pending = Number(line.slice(8).split(',')[0])
      if (!Number.isFinite(pending) || pending <= 0) return
    } else if (line.startsWith('#')) onTag?.(line, duration)
    else {
      if (!pending) return
      onSegment?.(pending)
      duration += pending
      pending = 0
    }
  }
  if (ended && !pending && duration > 0 && Number.isFinite(duration)) return duration
}

export function hlsAttributes(line: string): Map<string, string> {
  const list = line.slice(line.indexOf(':') + 1)
  return new Map(Array.from(list.matchAll(/(?:^|,)\s*([A-Z0-9-]+)=("[^"]*"|[^,]*)/g), match => [match[1]!, match[2]!.trim()]))
}

export function requiredAudioPlaylist(text: string, group: string, base: URL): URL | undefined {
  const tracks = text.split(/\r?\n/).map(line => line.trim()).filter(line => line.startsWith('#EXT-X-MEDIA:'))
    .map(hlsAttributes).filter(track => track.get('TYPE') === 'AUDIO' && track.get('GROUP-ID') === group)
  const selected = tracks.find(track => track.get('DEFAULT') === 'YES')
    ?? tracks.find(track => track.get('AUTOSELECT') === 'YES') ?? tracks[0]
  if (!selected) throw new Error('播放清单缺少音轨')
  const uri = selected.get('URI')
  return uri === undefined ? undefined : new URL(uri.slice(1, -1), base)
}

export function hlsFirstByteRange(value: string) {
  // The first segment has no predecessor from which to infer an offset.
  const match = /^(\d+)@(\d+)$/.exec(value.trim())
  const length = Number(match?.[1]), start = Number(match?.[2])
  const end = start + (length - 1)
  if (!(length > 0) || ![length, start, end].every(Number.isSafeInteger)) throw new Error('媒体分片范围无效')
  return { header: `bytes=${start}-${end}`, start, end, length }
}

/** Bytes to skip in the response before the segment begins. */
export function hlsRangeOffset(range: ReturnType<typeof hlsFirstByteRange>, status: number, contentRange: string | null | undefined, length: number) {
  if (status === 200 && (!Number.isFinite(length) || length > range.end)) return range.start
  if (status === 206 && (!contentRange || contentRange.startsWith(`bytes ${range.start}-${range.end}/`)) &&
      (!Number.isFinite(length) || length === range.length)) return 0
  throw new Error('媒体分片范围无效')
}
