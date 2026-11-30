import { Result } from 'effect'
import { AppendTargetNotFound, PatchAnchorFailed } from './contracts.ts'

/**
 * Page text operations, pure and CRDT-free: append to a page (or to one of its sections), patch anchored fragments, and
 * name the text a restore should produce. A caller turns the resulting text into one Yjs delta (`apply.ts`), so these
 * never touch a document and are tested as plain strings.
 */

const HeadingLine = /^(?<hashes>#{1,6})\s+(?<text>.*?)\s*$/u

/** A code fence line: up to three spaces, then a run of backticks or tildes, then the rest of the line. */
const FenceLine = /^ {0,3}(?<marker>`{3,}|~{3,})(?<rest>.*)$/u

type Heading = { readonly level: number; readonly text: string }

const headingOf = (line: string): Heading | undefined => {
  const match = HeadingLine.exec(line)
  const hashes = match?.groups?.['hashes']
  const text = match?.groups?.['text']
  if (hashes === undefined || text === undefined) return undefined
  return { level: hashes.length, text: text.replace(/\s+#+$/u, '').trim() }
}

/**
 * The heading lines of a page by line index, reading fenced code as body text: `#` lines inside a fence are example
 * content, not structure. A fence opens on three or more backticks or tildes and closes on a run of the same character
 * at least as long as the opener with nothing else on the line; an unclosed fence runs to the end of the page.
 */
const structuralHeadings = (lines: ReadonlyArray<string>): ReadonlyMap<number, Heading> => {
  const headings = new Map<number, Heading>()
  let fence: { readonly character: string; readonly length: number } | undefined
  for (const [index, line] of lines.entries()) {
    const match = FenceLine.exec(line)
    const marker = match?.groups?.['marker']
    const rest = match?.groups?.['rest'] ?? ''
    // A backtick opener whose info string holds a backtick is not a fence at all, it is inline code.
    const markerIsFence = marker !== undefined && !(marker.charAt(0) === '`' && rest.includes('`'))
    const character = markerIsFence ? marker.charAt(0) : ''
    const length = markerIsFence ? marker.length : 0
    if (fence === undefined) {
      if (markerIsFence) {
        fence = { character, length }
        continue
      }
      const heading = headingOf(line)
      if (heading !== undefined) headings.set(index, heading)
      continue
    }
    if (markerIsFence && character === fence.character && length >= fence.length && rest.trim() === '') fence = undefined
  }
  return headings
}

/** The body with a trailing newline, so appending twice never glues two lines together. */
const endsWithNewline = (text: string) => (text.length === 0 ? '' : text.endsWith('\n') ? text : `${text}\n`)

const addLinesOf = (add: string): ReadonlyArray<string> => {
  if (add.length === 0) return []
  const lines = add.split(/\r?\n/u)
  if (lines.at(-1) === '') lines.pop()
  return lines
}

const appendAtEnd = (text: string, add: string): string => (add.length === 0 ? text : `${endsWithNewline(text)}${endsWithNewline(add)}`)

/**
 * Appends Markdown at the end of the page, or at the end of the section `under` names (a heading, any level). The section
 * keeps its content order: a page with `## Steps` followed by `## Risks` gets the new lines under Steps, before Risks.
 */
const append = (input: { readonly text: string; readonly add: string; readonly under?: string | undefined }): Result.Result<string, AppendTargetNotFound> => {
  if (input.under === undefined) return Result.succeed(appendAtEnd(input.text, input.add))
  const wanted = input.under.trim().toLowerCase()
  const lines = input.text.split(/\r?\n/u)
  const headings = structuralHeadings(lines)
  const start = [...headings].find(([, heading]) => heading.text.toLowerCase() === wanted)?.[0] ?? -1
  if (start < 0)
    return Result.fail(
      new AppendTargetNotFound({
        under: input.under,
        headings: [...headings.values()].map(heading => heading.text),
        hint: `read the page with spaces.page.read and pick one of its headings, or append without \`under\` to add at the end of the page`,
      }),
    )
  const level = headings.get(start)?.level ?? 1
  // The section ends at the next heading of the same or a higher level, or at the end of the page.
  let end = lines.length
  for (const [index, heading] of headings) {
    if (index > start && heading.level <= level) {
      end = index
      break
    }
  }
  const section = lines.slice(start + 1, end)
  while (section.length > 0 && section[section.length - 1]?.trim() === '') section.pop()
  const rebuilt = [...lines.slice(0, start + 1), ...section, ...addLinesOf(input.add), ...(end < lines.length ? [''] : []), ...lines.slice(end)]
  return Result.succeed(endsWithNewline(rebuilt.join('\n')))
}

/** Occurrences of a literal fragment, not overlapping at the same position (`aa` in `aaa` matches once). */
const occurrences = (text: string, find: string): number => {
  if (find.length === 0) return text.length + 1
  let count = 0
  let from = 0
  while (from <= text.length - find.length) {
    const found = text.indexOf(find, from)
    if (found < 0) break
    count += 1
    from = found + find.length
  }
  return count
}

/**
 * Replaces fragments that each occur exactly once, in order. One anchor that matches zero or several times fails the whole
 * call with nothing applied, so a caller never gets half an edit: include enough surrounding text to be unambiguous.
 */
const patch = (input: {
  readonly text: string
  readonly edits: ReadonlyArray<{ readonly find: string; readonly replace: string }>
}): Result.Result<string, PatchAnchorFailed> => {
  let text = input.text
  for (const edit of input.edits) {
    const matches = occurrences(text, edit.find)
    if (matches !== 1)
      return Result.fail(
        new PatchAnchorFailed({
          find: edit.find,
          matches,
          hint:
            matches === 0
              ? 'read the page with spaces.page.read: the fragment is not there (it may have moved since the read)'
              : `include more surrounding text so \`find\` matches exactly once, or write the whole body with spaces.page.write (passing baseVersion)`,
        }),
      )
    text = text.replace(edit.find, () => edit.replace)
  }
  return Result.succeed(text)
}

/** What a restore must write: the revision's text, and whether that differs from the page as it stands now. */
const restoreTarget = (input: { readonly current: string; readonly revision: string }) => ({
  text: input.revision,
  changed: input.revision !== input.current,
})

/** The page text operations, in one namespace: append, patch and the target a restore writes. */
export const PageText = { append, patch, restoreTarget } as const
