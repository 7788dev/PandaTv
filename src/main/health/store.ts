import type { ResolvedBudgetConfig, ResolvedHealthConfig } from '../../shared/rules/config'
import { SourceHealthModel } from '../../shared/source-health-model'
import { readArchive, writeArchive } from './archive'
import { diagnosticCode } from '../diagnostics'
export type { LiveInput } from '../../shared/source-health-model'

const FLUSH_MS = 5 * 60 * 1000

export class SourceHealthStore extends SourceHealthModel {
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private flushing: Promise<void> | null = null

  constructor(private readonly path: string, cfg: ResolvedHealthConfig, budget: ResolvedBudgetConfig, now: () => number = () => Date.now()) {
    super(readArchive(path, cfg.decayVersion), cfg, budget, now)
  }

  scheduleFlush(): void {
    if (this.flushTimer) return
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null
      void this.flush()
    }, FLUSH_MS)
    this.flushTimer.unref?.()
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing
    this.flushing = Promise.resolve()
      .then(() => this.performFlush())
      .catch(error => {
        console.info('[health]', 'write failed', diagnosticCode(error))
      })
      .finally(() => { this.flushing = null })
    return this.flushing
  }

  private performFlush(): void {
    writeArchive(this.path, this.exportArchive())
  }

  async close(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer)
      this.flushTimer = null
    }
    await this.flush()
  }
}
