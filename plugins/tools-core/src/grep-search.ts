import { Effect, FileSystem, Path, Schema } from 'effect'
import { isBinary, splitLines } from './limits.ts'

/** One search as `fs.grep` hands it over: the files are already walked, filtered and in path order. */
export const GrepRequest = Schema.Struct({
  root: Schema.String,
  /** Relative to `root`. */
  files: Schema.Array(Schema.String),
  pattern: Schema.String,
  ignoreCase: Schema.Boolean,
  /** Matches kept; the rest are counted. */
  limit: Schema.Int,
  /** Characters kept of a matching line. */
  lineChars: Schema.Int,
  /** Larger files are skipped. */
  fileBytes: Schema.Int,
})
export type GrepRequest = typeof GrepRequest.Type

export const GrepAnswer = Schema.Struct({
  matches: Schema.Array(Schema.Struct({ path: Schema.String, line: Schema.Int, text: Schema.String })),
  total: Schema.Int,
})
export type GrepAnswer = typeof GrepAnswer.Type

const decoder = new TextDecoder()

/** The one spelling of the pattern's flags, so the check before a search and the search itself compile the same regex. */
const compile = (input: Pick<GrepRequest, 'pattern' | 'ignoreCase'>) => new RegExp(input.pattern, input.ignoreCase ? 'i' : '')

/**
 * Whether a pattern can take far longer than the text it reads. JavaScript's regex engine tries every way a repeat can
 * match, and nothing can interrupt it. Without a repeat or a group there is one way per position; with one, a long line is
 * enough (`a.*b` on a megabyte of `a`). Escapes and character classes go first: a `+` inside them repeats nothing.
 */
const canRunAway = (pattern: string): boolean => /[*+?{(]/u.test(pattern.replaceAll(/\\[\s\S]/gu, '').replaceAll(/\[[^\]]*\]/gu, ''))

/** Reads the files and tests each line. Files are read 16 at a time, in path order, so the kept matches are the first by path. */
const run = Effect.fn('fs grep search')(function* (request: GrepRequest) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const regex = compile(request)
  const matches: Array<GrepAnswer['matches'][number]> = []
  let total = 0
  /** Only the first `limit` matches are kept; the rest are counted, so a match-everything regex cannot fill the heap. */
  const searchFile = (file: string) =>
    Effect.gen(function* () {
      const absolute = path.join(request.root, file)
      const info = yield* fs.stat(absolute)
      if (info.type !== 'File' || Number(info.size) > request.fileBytes) return []
      const bytes = yield* fs.readFile(absolute)
      if (isBinary(bytes)) return []
      const found: Array<GrepAnswer['matches'][number]> = []
      splitLines(decoder.decode(bytes)).forEach((text, index) => {
        if (!regex.test(text)) return
        total++
        if (found.length < request.limit)
          found.push({ path: file, line: index + 1, text: text.length > request.lineChars ? `${text.slice(0, request.lineChars)}…` : text })
      })

      return found
    }).pipe(
      // A file deleted or made unreadable mid-walk is not a search failure: it simply has no matches.
      Effect.catchTag('PlatformError', () => Effect.succeed([])),
    )
  for (let start = 0; start < request.files.length; start += 16) {
    const batch = yield* Effect.forEach(request.files.slice(start, start + 16), searchFile, { concurrency: 16 })
    for (const found of batch) matches.push(...found.slice(0, request.limit - matches.length))
  }

  return { matches, total } satisfies GrepAnswer
})

/** `fs.grep`'s search over a list of files: the same code in the server and in the child that can be stopped (`grep-child.ts`). */
export class GrepSearch {
  static readonly compile = compile
  static readonly canRunAway = canRunAway
  static readonly run = run
}
