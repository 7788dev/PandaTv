// Vite lowers syntax, while dependencies still need this Safari 15 runtime API.
if (typeof Object.hasOwn !== 'function') {
  Object.defineProperty(Object, 'hasOwn', {
    configurable: true,
    writable: true,
    value: (value: unknown, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key),
  })
}
