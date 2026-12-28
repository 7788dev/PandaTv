export const replaySlot = 30 * 60

export interface LiveSource {
  id: string
  name: string
  enabled: boolean
  builtin: boolean
  remote: boolean
  count: number
  revision: number
}

export interface LiveChannel {
  id: string
  name: string
  group: string
  lines: string[]
  replayDays: number[]
}

export interface LiveView {
  sources: LiveSource[]
  active: string
  channels: LiveChannel[]
  selected: string
}

export type LiveChange =
  | { type: 'save'; id?: string; name: string; input: string }
  | { type: 'enable'; id: string; enabled: boolean }
  | { type: 'refresh' | 'remove' | 'activate'; id: string }

export interface LiveApi {
  get(): Promise<LiveView>
  input(id: string): Promise<string>
  change(action: LiveChange): Promise<LiveView>
  tune(source: string, channel: string, line: number, start?: number): Promise<{ url: string; format: 'mp4' | 'hls' }>
}
