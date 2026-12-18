import type { CustomSource, RoutePool } from './custom-routes'
import type { LocalSpiders } from './local-spiders'

export interface PlaybackRouteSource {
  readonly spiders?: LocalSpiders
  pool(): Promise<RoutePool>
}

/** Presents third-party routes and DRPY as one ordered source pool to the player. */
export class CombinedPlaybackRoutes implements PlaybackRouteSource {
  private current?: { thirdParty: RoutePool; drpy: RoutePool; value: RoutePool }
  private detach?: () => void

  constructor(
    private readonly thirdParty: PlaybackRouteSource & { readonly spiders?: LocalSpiders },
    private readonly drpy: PlaybackRouteSource,
  ) {}

  get spiders(): LocalSpiders | undefined { return this.thirdParty.spiders ?? this.drpy.spiders }

  async pool(): Promise<RoutePool> {
    const [thirdParty, drpy] = await Promise.all([this.thirdParty.pool(), this.drpy.pool()])
    if (this.current?.thirdParty.signal === thirdParty.signal && this.current.drpy.signal === drpy.signal) {
      return this.current.value
    }
    this.detach?.()
    const controller = new AbortController()
    const abort = () => controller.abort()
    if (thirdParty.signal.aborted || drpy.signal.aborted) abort()
    else {
      thirdParty.signal.addEventListener('abort', abort, { once: true })
      drpy.signal.addEventListener('abort', abort, { once: true })
    }
    const detach = () => {
      thirdParty.signal.removeEventListener('abort', abort)
      drpy.signal.removeEventListener('abort', abort)
    }
    controller.signal.addEventListener('abort', () => { this.detach = undefined; detach() }, { once: true })
    this.detach = detach
    const value: RoutePool = {
      builtInEnabled: thirdParty.builtInEnabled,
      sources: [...thirdParty.sources, ...drpy.sources] as readonly CustomSource[],
      signal: controller.signal,
    }
    this.current = { thirdParty, drpy, value }
    return value
  }
}
