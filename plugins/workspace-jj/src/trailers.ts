import { Schema } from 'effect'

/**
 * A Git trailer key: what `git interpret-trailers` reads back, so a consumer can find the line without guessing.
 * 1–64 letters, digits or `-`, starting with a letter.
 */
const TrailerKey = Schema.String.check(
  Schema.isPattern(/^[A-Za-z][A-Za-z0-9-]{0,63}$/u, {
    message: 'a Git trailer key: 1-64 letters, digits or "-", starting with a letter (for example "Notrecode-Thread")',
  }),
).annotate({ description: 'The trailer key, for example `Notrecode-Thread`.' })

/** One Git-style trailer line. A value is one bounded line: a trailer block stays part of a commit message. */
export const Trailer = Schema.Struct({
  key: TrailerKey,
  value: Schema.Trimmed.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(1_000),
    Schema.isPattern(/^[^\r\n]+$/u, { message: 'a single line: a Git trailer value carries no line break' }),
  ),
})
export type Trailer = typeof Trailer.Type

const trailerLine = /^([A-Za-z][A-Za-z0-9-]{0,63}):[ \t]*(.*)$/u

const keyOf = (line: string): string | undefined => {
  const match = trailerLine.exec(line)
  return match?.[1]?.toLowerCase()
}

/**
 * Appends Git-style trailers to a commit message and replaces a trailer already there, so applying the same trailers
 * twice produces the same text. The block is separated from the body by one blank line, as `git interpret-trailers`
 * expects. A key matches case-insensitively and duplicates collapse to one line.
 */
export const withTrailers = ({ message, trailers }: { readonly message: string; readonly trailers: ReadonlyArray<Trailer> }): string => {
  if (trailers.length === 0) return message
  const wanted = new Map<string, Trailer>()
  for (const trailer of trailers) wanted.set(trailer.key.toLowerCase(), trailer)
  const render = (trailer: Trailer) => `${trailer.key}: ${trailer.value}`
  const body = message.replace(/\s+$/u, '')
  if (body.length === 0) return [...wanted.values()].map(render).join('\n')
  const lines = body.split('\n')
  let start = lines.length
  while (start > 0 && trailerLine.test(lines[start - 1] ?? '')) start -= 1
  const trailing = lines.slice(start)
  // A trailing block counts when a blank line separates it from the body, or when the message is only that block and a
  // requested key makes it unambiguous.
  const separated = start > 0 && (lines[start - 1] ?? '').trim() === ''
  const block = start < lines.length && (separated || (start === 0 && trailing.some(line => wanted.has(keyOf(line) ?? ''))))
  if (!block) return `${body}\n\n${[...wanted.values()].map(render).join('\n')}`
  const kept: Array<string> = []
  const present = new Set<string>()
  for (const line of trailing) {
    const key = keyOf(line)
    if (key === undefined) {
      kept.push(line)
      continue
    }
    const desired = wanted.get(key)
    if (desired === undefined) {
      kept.push(line)
      continue
    }
    if (present.has(key)) continue
    present.add(key)
    kept.push(render(desired))
  }
  for (const [key, trailer] of wanted) if (!present.has(key)) kept.push(render(trailer))
  const head = lines.slice(0, start)
  return [...head, ...kept].join('\n')
}
