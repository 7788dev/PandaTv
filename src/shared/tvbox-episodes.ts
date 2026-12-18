const mediaExtension = /\.(?:mp4|mkv|avi|ts|flv|mov|wmv|rmvb|webm|m3u8|iso|mp3)(?:\s*[【\[(（][\s\S]*)?$/i
const sizeTag = /[【\[(（]\s*\d+(?:\.\d+)?\s*[KMGT]i?B?\s*[】\])）]/gi
const metadataTag = /[【\[(（][^】\])）]*[】\])）]\s*$/
const resolutions = new Set([360, 480, 540, 720, 1080, 1440, 2160, 4320])
const qualitySuffix = /[\s._~\-]+(?:[2-8]K|2160P|1080P|720P|HDR\w*|DV|\d{2,3}FPS|高码率?|蓝光|原盘)(?=[\s._~\-]|$)[\s\S]*$/i

export function isTvBoxFileTitle(title: string): boolean {
  return mediaExtension.test(title.trim())
}

/** File names carry episode numbers alongside size, year and resolution metadata. */
export function tvBoxEpisodeNumber(title: string): number | undefined {
  const raw = title.trim()
  const strict = /^(?:第)?0*(\d+)(?:集|期|话|回)?(?:已?完结|大结局|完)?$/.exec(raw) ?? /^(?:EP|E)0*(\d+)$/i.exec(raw)
  if (strict) return Number(strict[1]) || undefined
  const file = isTvBoxFileTitle(raw)
  let clean = raw.replace(sizeTag, '').replace(mediaExtension, '').trim()
  if (file || /(?:[2-8]K|\d{3,4}P|HDR|高码率|蓝光|原盘)/i.test(clean)) {
    while (metadataTag.test(clean)) clean = clean.replace(metadataTag, '').trim()
    clean = clean.replace(qualitySuffix, '').trim()
  }
  const cleanedStrict = /^(?:第)?0*(\d+)(?:集|期|话|回)?(?:已?完结|大结局|完)?$/.exec(clean)
  if (cleanedStrict && (file || clean !== raw)) {
    const value = Number(cleanedStrict[1])
    if (value >= 1 && value <= 9999 && !resolutions.has(value) && (value < 1900 || value > 2099)) return value
  }
  const explicit = /S\d{1,2}\s*E(\d{1,4})(?!\d)/i.exec(clean)
    ?? /第\s*(\d{1,4})\s*[集话期](?!\s*[上下中])/.exec(clean)
    ?? /(?:^|[\s._\-\[(（【])(?:EP?|E)(\d{1,4})(?=[\s._\-\])）】]|$)/i.exec(clean)
  const tail = explicit ?? (file ? /(?:^|[\s._\-\[(（【])(\d{1,4})$/.exec(clean) : null)
  const number = tail ? Number(tail[1]) : 0
  return number >= 1 && number <= 9999 && (explicit || (number < 1900 || number > 2099) && !resolutions.has(number)) ? number : undefined
}
