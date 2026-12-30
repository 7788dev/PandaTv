/** WebKit can report the old clock to several events for one seek. Recheck it
 * once after those events settle, including when playback is paused. */
export class StartupSeekCheck {
  private timer: ReturnType<typeof setTimeout> | undefined

  schedule(attempt: number, check: () => void, paused = false) {
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      check()
    }, Math.max(paused ? 500 : 150, 150 * 2 ** attempt))
  }

  cancel() {
    clearTimeout(this.timer)
    this.timer = undefined
  }
}

/** A paused iPhone may stop at metadata even after a seek. Ask WebKit to
 * decode silently only if ordinary preloading has not delivered a frame. */
export class PausedFrameLoader {
  private timer: ReturnType<typeof setTimeout> | undefined
  private visible = true
  private pending: (() => void) | undefined
  active = false

  constructor(private readonly video: HTMLVideoElement, private readonly muted: () => boolean) {}

  schedule(wanted: () => boolean, timeout: number, fail: () => void) {
    this.cancel()
    this.pending = () => {
      if (!wanted() || !this.video.paused || this.video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) return
      this.active = true
      this.video.muted = true
      const deadline = this.timer = setTimeout(() => { this.cancel(); fail() }, timeout)
      void this.video.play().catch(error => {
        if (this.timer !== deadline) return
        this.cancel()
        if (error.name !== 'AbortError' && error.name !== 'NotAllowedError') fail()
      })
    }
    if (this.visible) this.timer = setTimeout(this.pending, 600)
  }

  // A silent play request is just for a still frame. Stop it offscreen and
  // recheck whether the frame is still missing when the app returns.
  setVisible(visible: boolean) {
    if (visible === this.visible) return
    this.visible = visible
    if (!visible) this.stop(false)
    else if (this.pending) this.timer = setTimeout(this.pending, 600)
  }

  cancel(resume = false) {
    this.pending = undefined
    this.stop(resume)
  }

  private stop(resume: boolean) {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.active) return
    this.active = false
    if (!resume) this.video.pause()
    this.video.muted = this.muted()
  }
}

/** Count only time during which startup is wanted; a paused load keeps its remaining budget. */
export class StartupWatchdog {
  private remaining: number
  private wanted = false
  private visible = true
  private enabled = false
  private finished = false
  private startedAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(timeoutMs: number, private readonly onTimeout: () => void, private readonly now = () => performance.now()) {
    this.remaining = timeoutMs
  }

  setEnabled(enabled: boolean) {
    this.wanted = enabled
    this.update()
  }

  // A play event can arrive after the app was hidden, and a pause can
  // arrive before it returns. Keep intent independent of page visibility.
  setVisible(visible: boolean) {
    this.visible = visible
    this.update()
  }

  private update() {
    const enabled = this.wanted && this.visible
    if (this.finished || this.enabled === enabled) return
    if (this.enabled) {
      this.remaining = Math.max(0, this.remaining - Math.max(0, this.now() - this.startedAt))
      clearTimeout(this.timer)
      this.timer = undefined
    }
    this.enabled = enabled
    if (!enabled) return
    this.startedAt = this.now()
    this.timer = setTimeout(() => { this.finish(); this.onTimeout() }, this.remaining)
  }

  finish() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.enabled = false
    this.finished = true
  }
}
