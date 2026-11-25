import { Effect } from 'effect'
import { ArchiveInvalid } from './backup-archive-error.ts'

/**
 * A gzipped POSIX tar (ustar, GNU long names), so `tar -tzf backup.tar.gz` lists what a backup holds without maocode.
 * Written and read in memory through the Web `CompressionStream`, which Node, Bun and workerd all provide.
 */

export interface ArchiveEntry {
  readonly path: string
  readonly bytes: Uint8Array
}

const block = 512
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const octal = (value: number, width: number) => `${value.toString(8).padStart(width - 1, '0')}\0`

const header = (options: { readonly name: string; readonly size: number; readonly type: '0' | 'L'; readonly mtime: number }) => {
  const bytes = new Uint8Array(block)
  const put = (text: string, offset: number) => bytes.set(encoder.encode(text), offset)
  put(options.name, 0)
  put(octal(0o644, 8), 100)
  put(octal(0, 8), 108)
  put(octal(0, 8), 116)
  put(octal(options.size, 12), 124)
  put(octal(options.mtime, 12), 136)
  put('        ', 148)
  put(options.type, 156)
  put('ustar\0', 257)
  put('00', 263)
  const sum = bytes.reduce((total, byte) => total + byte, 0)
  put(`${sum.toString(8).padStart(6, '0')}\0 `, 148)
  return bytes
}

const padded = (bytes: Uint8Array) => {
  const out = new Uint8Array(Math.ceil(bytes.length / block) * block)
  out.set(bytes)
  return out
}

const tarOf = (entries: ReadonlyArray<ArchiveEntry>, mtime: number) => {
  const parts: Array<Uint8Array> = []
  for (const entry of entries) {
    const name = encoder.encode(entry.path)
    if (name.length >= 100) {
      parts.push(header({ name: '././@LongLink', size: name.length + 1, type: 'L', mtime }), padded(new Uint8Array([...name, 0])))
    }
    parts.push(header({ name: decoder.decode(name.slice(0, 99)), size: entry.bytes.length, type: '0', mtime }), padded(entry.bytes))
  }
  parts.push(new Uint8Array(block * 2))
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const text = (bytes: Uint8Array) => {
  const end = bytes.indexOf(0)
  return decoder.decode(end === -1 ? bytes : bytes.slice(0, end))
}

const invalid = (message: string) =>
  new ArchiveInvalid({ message, hint: 'Pass the .tar.gz file `installation.backup` wrote; a truncated or edited copy cannot be restored.' })

const entriesOf = (tar: Uint8Array): Effect.Effect<ReadonlyArray<ArchiveEntry>, ArchiveInvalid> =>
  Effect.suspend(() => {
    const entries: Array<ArchiveEntry> = []
    let offset = 0
    let longName: string | undefined
    while (offset + block <= tar.length) {
      const head = tar.subarray(offset, offset + block)
      if (head.every(byte => byte === 0)) return Effect.succeed(entries)
      const size = Number.parseInt(text(head.subarray(124, 136)).trim() || '0', 8)
      const type = String.fromCharCode(head[156] ?? 0)
      if (!Number.isFinite(size) || offset + block + size > tar.length) return Effect.fail(invalid('the archive is truncated'))
      const body = tar.slice(offset + block, offset + block + size)
      offset += block + Math.ceil(size / block) * block
      if (type === 'L') {
        longName = text(body)
        continue
      }
      if (type !== '0' && type !== '\0') continue
      const prefix = text(head.subarray(345, 500))
      const short = text(head.subarray(0, 100))
      entries.push({ path: longName ?? (prefix === '' ? short : `${prefix}/${short}`), bytes: body })
      longName = undefined
    }
    return Effect.fail(invalid('the archive has no end marker'))
  })

const through = (bytes: Uint8Array, stream: { readonly readable: ReadableStream<Uint8Array>; readonly writable: WritableStream<BufferSource> }) =>
  Effect.tryPromise({
    try: async () => new Uint8Array(await new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(stream)).arrayBuffer()),
    catch: cause => invalid(`the archive is not gzip data (${cause instanceof Error ? cause.message : String(cause)})`),
  })

/** One `.tar.gz` holding `entries` in order, every file stamped with `mtime` (seconds). */
const write = (options: { readonly entries: ReadonlyArray<ArchiveEntry>; readonly mtime: number }) =>
  through(tarOf(options.entries, options.mtime), new CompressionStream('gzip'))

/** The regular files of a `.tar.gz`, in archive order. */
const read = (bytes: Uint8Array) => Effect.flatMap(through(bytes, new DecompressionStream('gzip')), entriesOf)

export class BackupArchive {
  static readonly write = write
  static readonly read = read
}
