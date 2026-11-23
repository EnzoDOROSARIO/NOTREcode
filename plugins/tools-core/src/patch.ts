/**
 * The Codex `apply_patch` format (github.com/openai/codex, codex-rs/apply-patch, Apache-2.0), reimplemented:
 * parsing is lenient where models drift (missing first `@@`, blank context lines, a heredoc wrapper) and context
 * lines are sought exactly, then ignoring trailing whitespace, then ignoring surrounding whitespace.
 */

interface ChunkLine {
  /** ` ` context, `-` removed, `+` added. */
  readonly marker: ' ' | '-' | '+'
  readonly text: string
}

export interface UpdateChunk {
  /** Text after `@@`: a line that must appear before the chunk, used to narrow the search. */
  readonly context: string | undefined
  readonly lines: ReadonlyArray<ChunkLine>
  readonly endOfFile: boolean
}

export type Hunk =
  | { readonly _tag: 'Add'; readonly path: string; readonly content: string }
  | { readonly _tag: 'Delete'; readonly path: string }
  | { readonly _tag: 'Update'; readonly path: string; readonly moveTo: string | undefined; readonly chunks: ReadonlyArray<UpdateChunk> }

export interface PatchSyntaxError {
  readonly _tag: 'PatchSyntaxError'
  readonly message: string
  readonly path: string | undefined
}

const syntaxError = (message: string, path: string | undefined): PatchSyntaxError => ({ _tag: 'PatchSyntaxError', message, path })

const BEGIN = '*** Begin Patch'
const END = '*** End Patch'
const ADD = '*** Add File: '
const DELETE = '*** Delete File: '
const UPDATE = '*** Update File: '
const MOVE = '*** Move to: '
const EOF_MARKER = '*** End of File'

const isHunkHeader = (line: string) => line.startsWith(ADD) || line.startsWith(DELETE) || line.startsWith(UPDATE) || line.trim() === END

/** Drops a `<<'EOF' … EOF` shell heredoc wrapper a model sometimes copies from shell usage. */
const unwrapHeredoc = (lines: ReadonlyArray<string>): ReadonlyArray<string> => {
  const first = lines[0]?.trim() ?? ''
  const last = lines.at(-1)?.trim() ?? ''
  return /^(?:apply_patch\s+)?<<-?['"]?EOF['"]?$/u.test(first) && last === 'EOF' ? lines.slice(1, -1) : lines
}

export type ParseResult = { readonly _tag: 'Parsed'; readonly hunks: ReadonlyArray<Hunk> } | PatchSyntaxError

export const parsePatch = (text: string): ParseResult => {
  const lines = unwrapHeredoc(text.replace(/\r\n/gu, '\n').trim().split('\n'))
  if (lines[0]?.trim() !== BEGIN) return syntaxError(`the first line must be "${BEGIN}"`, undefined)
  if (lines.at(-1)?.trim() !== END) return syntaxError(`the last line must be "${END}"`, undefined)
  const hunks: Array<Hunk> = []
  let index = 1
  const body = lines.length - 1
  while (index < body) {
    const header = lines[index] ?? ''
    if (header.trim() === '') {
      index++
      continue
    }
    if (header.startsWith(ADD)) {
      const path = header.slice(ADD.length).trim()
      const added: Array<string> = []
      index++
      for (; index < body && !isHunkHeader(lines[index] ?? ''); index++) {
        const line = lines[index] ?? ''
        if (!line.startsWith('+')) return syntaxError(`every line of an added file starts with "+", got "${line.slice(0, 60)}"`, path)
        added.push(line.slice(1))
      }
      hunks.push({ _tag: 'Add', path, content: added.length === 0 ? '' : `${added.join('\n')}\n` })
      continue
    }
    if (header.startsWith(DELETE)) {
      hunks.push({ _tag: 'Delete', path: header.slice(DELETE.length).trim() })
      index++
      continue
    }
    if (!header.startsWith(UPDATE))
      return syntaxError(`expected "${ADD}", "${DELETE}" or "${UPDATE}" at line ${index + 1}, got "${header.slice(0, 60)}"`, undefined)
    const path = header.slice(UPDATE.length).trim()
    index++
    let moveTo: string | undefined
    if ((lines[index] ?? '').startsWith(MOVE)) {
      moveTo = (lines[index] ?? '').slice(MOVE.length).trim()
      index++
    }
    const chunks: Array<UpdateChunk> = []
    while (index < body && !isHunkHeader(lines[index] ?? '')) {
      const opener = lines[index] ?? ''
      let context: string | undefined
      if (opener.startsWith('@@')) {
        const rest = opener.slice(2).trim()
        context = rest.length > 0 ? rest : undefined
        index++
      } else if (chunks.length > 0) {
        return syntaxError(`expected "@@" to start the next chunk at line ${index + 1}, got "${opener.slice(0, 60)}"`, path)
      }
      const chunkLines: Array<ChunkLine> = []
      let endOfFile = false
      for (; index < body; index++) {
        const line = lines[index] ?? ''
        if (line.trim() === EOF_MARKER) {
          endOfFile = true
          index++
          break
        }
        if (line.startsWith('@@') || isHunkHeader(line)) break
        const marker = line === '' ? ' ' : line[0]
        if (marker === ' ' || marker === '-' || marker === '+') chunkLines.push({ marker, text: line.slice(1) })
        else return syntaxError(`chunk lines start with " ", "-" or "+", got "${line.slice(0, 60)}" at line ${index + 1}`, path)
      }
      if (chunkLines.length === 0) return syntaxError('an update chunk has no lines', path)
      chunks.push({ context, lines: chunkLines, endOfFile })
    }
    if (chunks.length === 0 && moveTo === undefined) return syntaxError('an update has no chunks', path)
    hunks.push({ _tag: 'Update', path, moveTo, chunks })
  }
  if (hunks.length === 0) return syntaxError('the patch changes no file', undefined)
  return { _tag: 'Parsed', hunks }
}

const comparisons: ReadonlyArray<(line: string) => string> = [line => line, line => line.trimEnd(), line => line.trim()]

/** First index at or after `start` where `pattern` occurs, trying stricter comparisons first. */
const seek = (lines: ReadonlyArray<string>, pattern: ReadonlyArray<string>, start: number, endOfFile: boolean): number | undefined => {
  if (pattern.length === 0) return start
  if (pattern.length > lines.length) return undefined
  const last = lines.length - pattern.length
  const from = endOfFile ? last : start
  for (const compare of comparisons) {
    for (let at = from; at <= last; at++) {
      if (pattern.every((line, offset) => compare(lines[at + offset] ?? '') === compare(line))) return at
    }
  }
  return endOfFile ? seek(lines, pattern, start, false) : undefined
}

export type ChunksResult = { readonly ok: true; readonly content: string } | { readonly ok: false; readonly message: string }

const oldOf = (lines: ReadonlyArray<ChunkLine>) => lines.flatMap(line => (line.marker === '+' ? [] : [line.text]))

/** Context lines keep the file's own text, so whitespace drift tolerated by `seek` is never written back. */
const replacementOf = (lines: ReadonlyArray<ChunkLine>, original: ReadonlyArray<string>) => {
  let cursor = 0
  return lines.flatMap(line => {
    if (line.marker === '+') return [line.text]
    const kept = original[cursor++] ?? line.text
    return line.marker === ' ' ? [kept] : []
  })
}

/** Applies update chunks to a file's text; the result always ends with a newline. */
export const applyChunks = (content: string, chunks: ReadonlyArray<UpdateChunk>): ChunksResult => {
  const lines = content.replace(/\r\n/gu, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  const replacements: Array<{ readonly at: number; readonly remove: number; readonly insert: ReadonlyArray<string> }> = []
  let cursor = 0
  for (const chunk of chunks) {
    if (chunk.context !== undefined) {
      const found = seek(lines, [chunk.context], cursor, false)
      if (found === undefined) return { ok: false, message: `the @@ context line "${chunk.context}" was not found` }
      cursor = found + 1
    }
    let chunkLines = chunk.lines
    if (oldOf(chunkLines).length === 0) {
      replacements.push({ at: lines.length, remove: 0, insert: replacementOf(chunkLines, []) })
      continue
    }
    let found = seek(lines, oldOf(chunkLines), cursor, chunk.endOfFile)
    const last = chunkLines.at(-1)
    if (found === undefined && last?.marker === ' ' && last.text === '') {
      chunkLines = chunkLines.slice(0, -1)
      found = seek(lines, oldOf(chunkLines), cursor, chunk.endOfFile)
    }
    if (found === undefined) return { ok: false, message: `these lines were not found:\n${oldOf(chunk.lines).join('\n')}` }
    const remove = oldOf(chunkLines).length
    replacements.push({ at: found, remove, insert: replacementOf(chunkLines, lines.slice(found, found + remove)) })
    cursor = found + remove
  }
  for (const replacement of replacements.toReversed()) lines.splice(replacement.at, replacement.remove, ...replacement.insert)
  return { ok: true, content: `${lines.join('\n')}\n` }
}
