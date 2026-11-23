import { Clock, Effect, FileSystem, Hash, Option } from 'effect'
import { type ParsedDocument, parseDocument } from './frontmatter.ts'
import { extractImports } from './imports.ts'

export interface CachedDocument {
  readonly parsed: ParsedDocument
  readonly imports: ReadonlyArray<string>
  readonly hash: string
}

export type FileRead =
  | { readonly _tag: 'Absent' }
  | { readonly _tag: 'Problem'; readonly problem: string; readonly recovery: string }
  | { readonly _tag: 'Read'; readonly realPath: string; readonly bytes: number; readonly document: CachedDocument; readonly fromCache: boolean }

interface Slot {
  readonly mtime: number
  readonly bytes: number
  readonly readAt: number
  readonly document: CachedDocument
}

export interface DocumentCacheOptions {
  readonly capacity: number
  readonly racyWindowMillis: number
  readonly maxBytes: number
}

const contentHash = (text: string): string => `${(Hash.string(text) >>> 0).toString(16).padStart(8, '0')}-${text.length.toString(16)}`

/**
 * Parsed instruction files keyed by real path. A slot is reused while the file's mtime and size are unchanged and
 * the file was already older than `racyWindowMillis` when it was read, the "racy git" rule: an edit landing in the
 * same mtime tick as the read cannot hide behind an unchanged timestamp.
 */
export const makeDocumentCache = (options: DocumentCacheOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const slots = new Map<string, Slot>()

    const problem = (path: string, error: { readonly message: string }): FileRead => ({
      _tag: 'Problem',
      problem: `cannot read: ${error.message}`,
      recovery: `check that ${path} is readable by the harness, or remove it`,
    })

    const read = (path: string): Effect.Effect<FileRead> =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis
        const info = yield* fs.stat(path)
        if (info.type !== 'File') return { _tag: 'Absent' } satisfies FileRead
        const bytes = Number(info.size)
        if (bytes > options.maxBytes)
          return {
            _tag: 'Problem',
            problem: `larger than ${options.maxBytes} bytes (${bytes})`,
            recovery: 'split it into smaller files or applyTo-scoped rules, or raise the plugin option maxBytes',
          } satisfies FileRead
        const realPath = yield* fs.realPath(path)
        const mtime = Option.map(info.mtime, date => date.getTime())
        const slot = slots.get(realPath)
        if (
          slot !== undefined &&
          Option.isSome(mtime) &&
          slot.mtime === mtime.value &&
          slot.bytes === bytes &&
          slot.mtime + options.racyWindowMillis <= slot.readAt
        ) {
          slots.delete(realPath)
          slots.set(realPath, slot)
          return { _tag: 'Read', realPath, bytes, document: slot.document, fromCache: true } satisfies FileRead
        }
        const text = yield* fs.readFileString(path)
        const parsed = parseDocument(text)
        const document: CachedDocument = { parsed, imports: extractImports(parsed.body), hash: contentHash(text) }
        slots.delete(realPath)
        if (Option.isSome(mtime)) slots.set(realPath, { mtime: mtime.value, bytes, readAt: startedAt, document })
        for (const key of slots.keys()) {
          if (slots.size <= options.capacity) break
          slots.delete(key)
        }
        return { _tag: 'Read', realPath, bytes, document, fromCache: false } satisfies FileRead
      }).pipe(Effect.catch(error => Effect.succeed(error.reason._tag === 'NotFound' ? ({ _tag: 'Absent' } satisfies FileRead) : problem(path, error))))

    return { read }
  })
