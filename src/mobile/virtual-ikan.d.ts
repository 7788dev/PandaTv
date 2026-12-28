declare module 'virtual:panda-ikan' {
  export default function createIkan(bindings: Record<'req' | 'joinUrl' | 'pdfa' | 'pdfh' | 'pd', (...args: never[]) => unknown>): {
    init(options: object): Promise<void>
    search(keyword: string, quick: boolean, page: string): Promise<unknown>
    detail(id: string): Promise<unknown>
    play(flag: string, id: string, flags: string[]): Promise<unknown>
  }
}
