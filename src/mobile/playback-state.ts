import type { PlaybackRuntimeRules } from '../shared/api'
import type { ResolvedHealthConfig } from '../shared/rules/config'
import { AlignmentOffsets, emptyOffsetArchive, parseOffsetArchive, type OffsetArchive } from '../shared/alignment-offsets'
import { emptyArchive, parseArchive, type SourceHealthArchive } from '../shared/source-health-archive'
import { SourceHealthModel } from '../shared/source-health-model'
import { storageRead, storageWrite } from './native-bridge'

export interface MobilePlaybackCalibration extends PlaybackRuntimeRules {
  health: ResolvedHealthConfig
}

export interface PlaybackStorage {
  read(key: string): Promise<string | null>
  write(key: string, value: string): Promise<void>
}

const HEALTH_KEY = 'source-health-v1'
const OFFSET_KEY = 'align-offsets-v1'
const FLUSH_MS = 1000

async function readStored<T>(storage: PlaybackStorage, key: string, parse: (text: string) => T): Promise<{ value?: T; saved?: string }> {
  for (const candidate of [key, key + '-backup']) {
    try {
      const saved = await storage.read(candidate)
      if (saved !== null) return { value: parse(saved), saved }
    } catch { /* Playback hints can be restored from their last valid backup. */ }
  }
  return {}
}

export class MobilePlaybackState {
  readonly health: SourceHealthModel
  readonly offsets: AlignmentOffsets
  private revision = 0
  private writtenRevision = 0
  private healthRevision = 0
  private offsetRevision = 0
  private writtenHealth = 0
  private writtenOffsets = 0
  private timer?: ReturnType<typeof setTimeout>
  private writing?: Promise<void>
  private closed = false
  private savedHealth?: string
  private savedOffsets?: string

  private constructor(calibration: MobilePlaybackCalibration, private readonly storage: PlaybackStorage,
    health: { value?: SourceHealthArchive; saved?: string },
    offsets: { value?: OffsetArchive; saved?: string },
    now: () => number) {
    this.savedHealth = health.saved
    this.savedOffsets = offsets.saved
    this.health = new SourceHealthModel(health.value ?? emptyArchive(calibration.health.decayVersion, now()),
      calibration.health, calibration.budget, now, () => this.changed('health'))
    this.offsets = new AlignmentOffsets(calibration.alignment.offsetTtlDays, calibration.alignment.ratioTolerance,
      offsets.value ?? emptyOffsetArchive(), now, () => this.changed('offsets'))
  }

  static async load(calibration: MobilePlaybackCalibration,
    storage: PlaybackStorage = { read: storageRead, write: storageWrite }, now: () => number = () => Date.now()): Promise<MobilePlaybackState> {
    const [health, offsets] = await Promise.all([
      readStored(storage, HEALTH_KEY, text => parseArchive(text, calibration.health.decayVersion)),
      readStored(storage, OFFSET_KEY, parseOffsetArchive),
    ])
    return new MobilePlaybackState(calibration, storage, health, offsets, now)
  }

  private changed(kind: 'health' | 'offsets'): void {
    if (this.closed) return
    this.revision++
    if (kind === 'health') this.healthRevision = this.revision
    else this.offsetRevision = this.revision
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, FLUSH_MS)
    this.timer.unref?.()
  }

  async flush(): Promise<void> {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.writing) return this.writing
    if (this.revision === this.writtenRevision) return
    this.writing = (async () => {
      while (this.revision !== this.writtenRevision) {
        const revision = this.revision
        const healthRevision = this.healthRevision, offsetRevision = this.offsetRevision
        if (healthRevision !== this.writtenHealth) {
          const health = JSON.stringify(this.health.exportArchive())
          if (this.savedHealth !== undefined) await this.storage.write(HEALTH_KEY + '-backup', this.savedHealth)
          await this.storage.write(HEALTH_KEY, health)
          this.savedHealth = health
          this.writtenHealth = healthRevision
        }
        if (offsetRevision !== this.writtenOffsets) {
          const offsets = JSON.stringify(this.offsets.exportArchive())
          if (this.savedOffsets !== undefined) await this.storage.write(OFFSET_KEY + '-backup', this.savedOffsets)
          await this.storage.write(OFFSET_KEY, offsets)
          this.savedOffsets = offsets
          this.writtenOffsets = offsetRevision
        }
        this.writtenRevision = revision
      }
    })().catch(() => {
      console.info('[playback-state] Write failed; keeping playback hints for the next flush')
    }).finally(() => { this.writing = undefined })
    return this.writing
  }

  async close(): Promise<void> {
    this.closed = true
    await this.flush()
  }
}
