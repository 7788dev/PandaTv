import { localRequest } from './cancellation'
import { RemoteSourceRules, SOURCE_RULES_CACHE, SOURCE_RULES_TIMEOUT_MS, SOURCE_RULES_URL } from '../shared/source-rules'
import { proxyFetch, storageRead, storageWrite } from './native-bridge'

export async function downloadManifest(url: string) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), SOURCE_RULES_TIMEOUT_MS)
  try {
    const response = await proxyFetch(url, {
      headers: { Accept: 'application/json' },
      timeoutMs: SOURCE_RULES_TIMEOUT_MS,
      followRedirects: false,
      publicOnly: true,
      signal: controller.signal,
    })
    if (response.status !== 200) throw new Error('Default sources HTTP ' + response.status)
    return response.text
  } finally {
    clearTimeout(timer)
  }
}

export function mobileSourceRules(updated: () => void) {
  return new RemoteSourceRules({
    download: () => downloadManifest(SOURCE_RULES_URL),
    read: () => storageRead(SOURCE_RULES_CACHE),
    bundled: () => localRequest(async signal => {
      const response = await fetch('./resources/play-sources.json', { signal })
      if (!response.ok) throw new Error('Default sources asset HTTP ' + response.status)
      return response.text()
    }),
    write: text => storageWrite(SOURCE_RULES_CACHE, text),
    updated,
  })
}
