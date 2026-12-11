import { Readable } from 'node:stream'

export function webReadable(stream: Readable): ReadableStream<Uint8Array> {
  const web: unknown = Readable.toWeb(stream)
  if (!(web instanceof ReadableStream)) throw new Error('Readable.toWeb gave no web ReadableStream')
  return web
}
