const createNotFoundError = (name: string) =>
  new DOMException(`File not found: ${name}`, 'NotFoundError')

export const createMemoryOpfsDirectory = () => {
  const files = new Map<string, string>()

  const directory = {
    async getFileHandle(name: string, options?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!options?.create) throw createNotFoundError(name)
        files.set(name, '')
      }
      return {
        async getFile() {
          const content = files.get(name)
          if (content === undefined) throw createNotFoundError(name)
          return {
            text: async () => content
          } as File
        },
        async createWritable() {
          let staged = ''
          let closed = false
          return {
            async write(data: string | BufferSource | Blob) {
              if (typeof data === 'string') {
                staged += data
                return
              }
              if (data instanceof Blob) {
                staged += await data.text()
                return
              }
              const bytes = ArrayBuffer.isView(data)
                ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                : new Uint8Array(data)
              staged += new TextDecoder().decode(bytes)
            },
            async close() {
              if (!closed) {
                closed = true
                files.set(name, staged)
              }
            },
            async abort() {
              closed = true
            }
          } as unknown as FileSystemWritableFileStream
        }
      } as unknown as FileSystemFileHandle
    },
    async removeEntry(name: string) {
      if (!files.delete(name)) throw createNotFoundError(name)
    }
  } as unknown as FileSystemDirectoryHandle

  return { directory, files }
}
