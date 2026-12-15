// Vite lowers syntax, while dependencies still need missing WebView and Safari APIs.
export function installMobileCompat(): void {
  if (typeof Node !== 'undefined' && typeof Node.prototype.getRootNode !== 'function') {
    Object.defineProperty(Node.prototype, 'getRootNode', {
      configurable: true,
      writable: true,
      value: function getRootNode(this: Node): Node {
        let root = this
        while (root.parentNode) root = root.parentNode
        return root
      },
    })
  }

  if (typeof Object.hasOwn !== 'function') {
    Object.defineProperty(Object, 'hasOwn', {
      configurable: true,
      writable: true,
      value: (value: unknown, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key),
    })
  }

  if (typeof Array.prototype.at !== 'function') {
    Object.defineProperty(Array.prototype, 'at', {
      configurable: true,
      writable: true,
      value: function at<T>(this: T[], index: number): T | undefined {
        const length = this.length >>> 0
        const relative = Math.trunc(index) || 0
        const target = relative >= 0 ? relative : length + relative
        return target < 0 || target >= length ? undefined : this[target]
      },
    })
  }

  if (typeof String.prototype.at !== 'function') {
    Object.defineProperty(String.prototype, 'at', {
      configurable: true,
      writable: true,
      value: function at(this: string, index: number): string | undefined {
        const text = String(this)
        const relative = Math.trunc(index) || 0
        const target = relative >= 0 ? relative : text.length + relative
        return target < 0 || target >= text.length ? undefined : text[target]
      },
    })
  }

  if (typeof Array.prototype.findLast !== 'function') {
    Object.defineProperty(Array.prototype, 'findLast', {
      configurable: true,
      writable: true,
      value: function findLast<T>(
        this: T[],
        predicate: (value: T, index: number, array: T[]) => unknown,
        thisArg?: unknown,
      ): T | undefined {
        for (let index = (this.length >>> 0) - 1; index >= 0; index--) {
          const value = this[index]
          if (predicate.call(thisArg, value, index, this)) return value
        }
        return undefined
      },
    })
  }

  if (typeof Array.prototype.findLastIndex !== 'function') {
    Object.defineProperty(Array.prototype, 'findLastIndex', {
      configurable: true,
      writable: true,
      value: function findLastIndex<T>(
        this: T[],
        predicate: (value: T, index: number, array: T[]) => unknown,
        thisArg?: unknown,
      ): number {
        for (let index = (this.length >>> 0) - 1; index >= 0; index--) {
          if (predicate.call(thisArg, this[index], index, this)) return index
        }
        return -1
      },
    })
  }
}

installMobileCompat()
