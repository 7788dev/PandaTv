/** Package-owned entry points; arbitrary assets: addresses remain invalid. */
export const BUNDLED_JS_APIS = ['assets://panda/drpy.js'] as const
export function isBundledJsApi(value: string): boolean {
  return (BUNDLED_JS_APIS as readonly string[]).includes(value)
}
