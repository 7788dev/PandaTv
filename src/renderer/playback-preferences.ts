import type { Quality, Settings, Speed } from '../contract/types'
import type { VideoFitMode } from './video-frame'

/** A player's temporary choices survive episodes, until the viewer explicitly saves a new default. */
export class PlaybackPreferences {
  pendingAudio?: Pick<Settings, 'volume' | 'muted'>
  speed?: Speed
  activeSpeed?: Speed
  quality?: Quality
  videoFitMode?: VideoFitMode
  private defaultSpeed?: Speed

  observeDefaults(settings: { speed?: Speed }) {
    if (settings.speed !== undefined) {
      if (this.defaultSpeed !== undefined && this.defaultSpeed !== settings.speed) { this.speed = undefined; this.activeSpeed = undefined }
      this.defaultSpeed = settings.speed
    }
  }

  defaultsSaved(patch: Partial<Settings>) {
    if (patch.speed !== undefined) { this.speed = undefined; this.activeSpeed = undefined; this.defaultSpeed = patch.speed }
  }

  wantedQuality(): Quality {
    return this.quality ?? '1080P'
  }
}

export const playbackPreferences = new PlaybackPreferences()
