const { rm, rmSync } = require('node:fs')

// temp@0.9.4 uses only callback cleanup and cleanupSync for literal paths it created.
// Keep that contract without bringing rimraf@2's deprecated glob dependency into packaging.
function options(input) {
  return { recursive: true, force: true, maxRetries: input?.maxBusyTries ?? 3, retryDelay: 100 }
}

function cleanup(path, input, callback) {
  if (typeof input === 'function') { callback = input; input = undefined }
  if (typeof callback !== 'function') throw new TypeError('Cleanup callback is required')
  rm(path, options(input), callback)
}
cleanup.sync = (path, input) => rmSync(path, options(input))
module.exports = cleanup
