import { liveUrl, type LiveStream } from './live-playlist'
import { replaySlot } from './live'

function timestamp(seconds: number) {
  const date = new Date(seconds * 1000)
  return [date.getFullYear(), date.getMonth() + 1, date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()]
    .map(n => String(n).padStart(2, '0')).join('')
}

// Keep source templates and original URLs on the playback side of the bridge.
export function replayStream(stream: LiveStream, start: number, now: number): LiveStream {
  const spec = stream.replay
  const end = start + replaySlot
  if (!spec || !Number.isSafeInteger(start) || end > now || start < now - spec.days * 86400) {
    throw new Error('该时段暂不可回放')
  }
  const values: Record<string, number | string> = {
    utc: start, start, utcend: end, end, duration: replaySlot, lutc: now,
    '(b)yyyyMMddHHmmss': timestamp(start), '(e)yyyyMMddHHmmss': timestamp(end),
  }
  const template = spec.template.replace(/\$?\{([^}]+)\}/g, (_, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(values, key)) throw new Error('此回放格式暂不支持')
    return String(values[key])
  })
  const url = spec.append ? liveUrl(appendReplay(stream.url, template)) : liveUrl(template, spec.base ?? stream.url)
  return { ...stream, url: url.href }
}

// Preserve the original query bytes, including escaped channel identifiers.
function appendReplay(url: string, template: string) {
  if (!/^[?&]/.test(template)) return url + template
  const separator = !url.includes('?') ? '?' : /[?&]$/.test(url) ? '' : '&'
  return url + separator + template.slice(1)
}
