/** One run of words in a line, marked when the other side does not have it (GitHub's darker word highlight). */
export interface WordRun {
  readonly text: string
  readonly changed: boolean
}

/** Past this many word pairs the lines are drawn whole: a highlight is a reading aid, never worth a slow frame. */
const maxCells = 200_000

const tokens = (text: string): ReadonlyArray<string> => text.match(/\s+|[^\s]+/gu) ?? []

const runsOf = (words: ReadonlyArray<string>, kept: ReadonlyArray<boolean>): ReadonlyArray<WordRun> =>
  words.reduce<Array<WordRun>>((runs, word, index) => {
    const changed = !kept[index] && word.trim() !== ''
    const last = runs.at(-1)
    // Whitespace joins the run before it, so a changed phrase reads as one highlight.
    if (last !== undefined && (last.changed === changed || word.trim() === '')) {
      runs[runs.length - 1] = { text: last.text + word, changed: last.changed }
      return runs
    }
    runs.push({ text: word, changed })
    return runs
  }, [])

/**
 * The two sides of a suggested change split into runs, with the words only one side has marked: the longest common
 * word sequence stays plain. Lines too long to compare cheaply come back whole and unmarked.
 */
/** Both sides of one suggested change, as runs. */
export interface WordDiff {
  readonly before: ReadonlyArray<WordRun>
  readonly after: ReadonlyArray<WordRun>
}

export const wordDiff = (before: string, after: string): WordDiff => {
  const left = tokens(before)
  const right = tokens(after)
  if (left.length * right.length > maxCells) return { before: [{ text: before, changed: false }], after: [{ text: after, changed: false }] }
  const width = right.length + 1
  const table = new Int32Array((left.length + 1) * width)
  const at = (i: number, j: number): number => table[i * width + j] ?? 0
  for (let i = left.length - 1; i >= 0; i -= 1)
    for (let j = right.length - 1; j >= 0; j -= 1) table[i * width + j] = left[i] === right[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1))
  const keptLeft = Array.from(left, () => false)
  const keptRight = Array.from(right, () => false)
  let i = 0
  let j = 0
  while (i < left.length && j < right.length) {
    if (left[i] === right[j]) {
      keptLeft[i] = true
      keptRight[j] = true
      i += 1
      j += 1
    } else if (at(i + 1, j) >= at(i, j + 1)) i += 1
    else j += 1
  }
  return { before: runsOf(left, keptLeft), after: runsOf(right, keptRight) }
}
