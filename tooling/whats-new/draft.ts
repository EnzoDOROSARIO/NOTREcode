/**
 * What's new from landed revisions (owner round 33 item 18): a change a person would notice carries one trailer per line
 * of note, `Whats-New: <plugin>: <what changed, in their words>`, the author's call as a changeset is (Changesets,
 * GitHub's release-drafter labels). Every other change writes nothing, so the panel never holds one entry per tiny fix.
 * Pure: `main.ts` reads the revisions and the files, this decides the text.
 */

export interface WhatsNewEntry {
  readonly plugin: string
  /** `YYYY-MM-DD`, the day the revision landed. */
  readonly date: string
  readonly line: string
}

const trailer = /^Whats-New:\s*([a-z0-9][a-z0-9-]*):\s*(\S.*?)\s*$/gmu

const entriesOf = (revision: { readonly description: string; readonly date: string }): ReadonlyArray<WhatsNewEntry> =>
  [...revision.description.matchAll(trailer)].map(match => ({ plugin: match[1] ?? '', date: revision.date, line: match[2] ?? '' }))

const heading = (version: string, date: string) => `## ${version} — ${date}`

/**
 * The note file with every entry in it: a line already in the file is skipped (a second run changes nothing), a day
 * with a section for this version gets its new lines at the end of it, any other day a new section, newest first, under
 * the front matter. A plugin without a file gets one.
 */
const apply = (options: {
  readonly text: string | undefined
  readonly plugin: string
  readonly version: string
  readonly entries: ReadonlyArray<WhatsNewEntry>
}): string => {
  const lines = (options.text ?? ['---', `plugin: ${options.plugin}`, '---', ''].join('\n')).split('\n')
  const present = new Set(lines.filter(line => line.startsWith('- ')).map(line => line.slice(2)))
  const fresh = options.entries.filter(entry => entry.plugin === options.plugin && !present.has(entry.line))
  const days = [...new Set(fresh.map(entry => entry.date))].toSorted()
  // The oldest day first, each new section placed above the ones before it: the file ends newest first.
  for (const day of days) {
    const added = [...new Set(fresh.filter(entry => entry.date === day).map(entry => `- ${entry.line}`))]
    const at = lines.indexOf(heading(options.version, day))
    if (at !== -1) {
      const next = lines.findIndex((line, index) => index > at && line.startsWith('## '))
      const end = next === -1 ? lines.length : next
      const last = lines.slice(0, end).findLastIndex(line => line.startsWith('- '))
      lines.splice(last + 1, 0, ...added)
      continue
    }
    const close = lines.indexOf('---', 1)
    const firstSection = lines.findIndex(line => line.startsWith('## '))
    const insertAt = firstSection === -1 ? lines.length : firstSection
    const section = [heading(options.version, day), '', ...added, '']
    lines.splice(insertAt, 0, ...(insertAt === close + 1 ? ['', ...section] : section))
  }
  const text = lines.join('\n').replaceAll(/\n{3,}/gu, '\n\n')
  return text.endsWith('\n') ? text : `${text}\n`
}

export class WhatsNewDraft {
  static readonly entriesOf = entriesOf
  static readonly apply = apply
}
