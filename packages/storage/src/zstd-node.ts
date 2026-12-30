// oxlint-disable-next-line no-restricted-imports -- zstd: the Web `CompressionStream` has no zstd format, while Node and Bun both ship it in zlib; segments are local files, never written in a worker.
import { constants, zstdCompress, zstdDecompress } from 'node:zlib'
import { Effect } from 'effect'

// `#zstd` resolves here everywhere but in a Worker build (`workerd` condition of the package's `imports`), which takes
// `zstd-absent.ts` instead.

const compressionLevel = 12

/** The packing runs beside the event loop: at this level a segment of some megabytes takes long enough to hold up every request. */
export const packed = (text: string) =>
  Effect.callback<Uint8Array, Error>(resume => {
    zstdCompress(text, { params: { [constants.ZSTD_c_compressionLevel]: compressionLevel } }, (error, bytes) =>
      resume(error === null ? Effect.succeed(bytes) : Effect.fail(error)),
    )
  })

export const unpacked = (bytes: Uint8Array) =>
  Effect.callback<Uint8Array<ArrayBuffer>, Error>(resume => {
    zstdDecompress(bytes, (error, text) =>
      resume(error === null ? Effect.succeed(new Uint8Array(text.buffer, text.byteOffset, text.byteLength)) : Effect.fail(error)),
    )
  })
