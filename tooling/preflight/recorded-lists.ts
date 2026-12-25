import { growingTablesTest, recordedLists } from '@notrecode/project-checks/tree-guards'

/**
 * Which recorded lists the small check runs for a change: two lines of 2026-12-25 added a contribution to the agent loop
 * without its row in `contributions-snapshot.test.ts`, and each stopped a landing batch. Two questions, both answered yes:
 * does the change write a declaration, and does the test selection say the change reaches that list. The selection alone
 * names most lists for any edit of a plugin, since they load every built-in.
 */

/** Code whose lines can move a list. A test or a drawing declares nothing the product registers. */
const isSource = (file: string) => /^(?:packages|plugins|apps)\/.*\.[cm]?tsx?$/u.test(file) && !/\/test\/|\.test\.[cm]?tsx?$/u.test(file)

/** What records a list, or is one: a change of the file itself is a declaration. */
const isRecording = (file: string) => /\.gen\.ts$|\/generated\/|(?:^|\/)features\.json$|\/__snapshots__\/|(?:^|\/)feature-map\.md$/u.test(file)

/** A registration, an operation, a flag or a setting, their names and their words. */
const declaration =
  /\b(?:contribute|contributeEach|whenLoaded|define[A-Z]\w*)\b|\bSchema\.[a-zA-Z]|\.annotate\(|\bexposure\s*:|\b(?:id|name|band|strength|description)\s*:\s*['"`]/u

/** A statement over a table, as the rule on growing tables reads it. */
const statement = /\bsql(?:<[^`]*>)?`|\b(?:SELECT|FROM|JOIN|WHERE|UPDATE|DELETE|CREATE)\b/u

const comment = /^\s*(?:\/\/|\/?\*)/u

/** The lines a `git diff -U0` adds or removes, by file. */
const movedLines = (diff: string) => {
  const moved: Array<{ readonly file: string; readonly line: string }> = []
  let file = ''
  let header = true
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      header = true
      file = / b\/(.+)$/u.exec(line)?.[1] ?? ''
    } else if (line.startsWith('@@')) header = false
    else if (!header && /^[+-]/u.test(line)) moved.push({ file, line: line.slice(1) })
  }

  return moved
}

/** The lists this change could make outdated by what it writes; none for a change that declares nothing. */
const candidates = (input: { readonly changed: ReadonlyArray<string>; readonly diff: string }): ReadonlyArray<string> => {
  const lines = movedLines(input.diff).filter(each => isSource(each.file) && !comment.test(each.line))
  const declares = input.changed.some(isRecording) || lines.some(each => declaration.test(each.line))
  const queries = lines.some(each => statement.test(each.line))

  return [...(declares ? recordedLists : []), ...(queries ? [growingTablesTest] : [])]
}

const reachedLabel = 'recorded lists this change reaches: '

/** The line the selection step prints for the lists among the files it picked. */
const reachedLine = (selected: ReadonlyArray<string>) => {
  const reached = [...recordedLists, growingTablesTest].filter(file => selected.includes(file))
  return `${reachedLabel}${reached.length === 0 ? 'none' : reached.join(' ')}`
}

/** What that line named. Without one the selection could not say, and every candidate runs. */
const reachedOf = (output: string): ReadonlyArray<string> | undefined => {
  const said = output.split('\n').find(line => line.startsWith(reachedLabel))
  return said
    ?.slice(reachedLabel.length)
    .split(' ')
    .filter(file => file !== 'none')
}

/** The lists to run: candidates the change reaches, without the files another step ran already. */
const toRun = (input: {
  readonly candidates: ReadonlyArray<string>
  readonly reached: ReadonlyArray<string> | undefined
  readonly ran: ReadonlyArray<string>
}) => input.candidates.filter(file => (input.reached?.includes(file) ?? true) && !input.ran.includes(file))

export const RecordedLists = { candidates, reachedLabel, reachedLine, reachedOf, toRun }
