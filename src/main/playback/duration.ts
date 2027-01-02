import { createHash } from 'node:crypto'
import { hlsVodDuration } from '../../shared/hls'

export interface DurationReading {
  seconds: number | null
  source: 'hls-extinf' | 'mp4-moov' | 'missing'
  fingerprint: string | null
}

const missing = (): DurationReading => ({ seconds: null, source: 'missing', fingerprint: null })

export function manifestFingerprint(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

export function hlsDuration(text: string): DurationReading {
  const seconds = hlsVodDuration(text)
  if (seconds === undefined) return missing()
  return { seconds, source: 'hls-extinf', fingerprint: manifestFingerprint(text) }
}

export function mp4Duration(head: Buffer): DurationReading {
  const index = head.indexOf(Buffer.from('mvhd', 'ascii'))
  if (index < 4 || index + 8 > head.length) return missing()
  const version = head[index + 4]
  if (version !== 0 && version !== 1) return missing()
  const base = index + 8
  const durationEnd = base + (version === 1 ? 28 : 16)
  if (durationEnd > head.length) return missing()
  const timescale = version === 1 ? head.readUInt32BE(base + 16) : head.readUInt32BE(base + 8)
  const duration = version === 1 ? head.readBigUInt64BE(base + 20) : head.readUInt32BE(base + 12)
  const unknown = version === 1 ? 0xffff_ffff_ffff_ffffn : 0xffff_ffff
  if (timescale === 0 || duration <= 0 || duration === unknown) return missing()
  return { seconds: Number(duration) / timescale, source: 'mp4-moov', fingerprint: null }
}
