/**
 * A verdict line runs to 1 500 characters and more, a ledger row keeps its first 300: the reds and the commit. What a
 * helper runs next stands after them, so those notes follow the cut: which steps a re-gate reused, and the repro command.
 */
const mark = '…; '
const reproColumns = 600

const reproOf = (text: string) => {
  const repro = /(?:^|\s)(repro=[0-9a-f]{7,40} .+)$/u.exec(text)?.[1]
  if (repro === undefined || repro.length <= reproColumns) return repro
  // Cut between two files: half a path would name a test that does not exist.
  return `${repro.slice(0, repro.lastIndexOf(' ', reproColumns))} …`
}

export const RowNotes = {
  /** The notes of a whole verdict line, in the order a row shows them. */
  of: (text: string): ReadonlyArray<string> =>
    [/; (regate .+?)(?:\);|; steps: |\)$)/u.exec(text)?.[1], reproOf(text)].flatMap(note => (note === undefined ? [] : [note])),
  /** A row's cut text, then each note the cut took. */
  add: (cut: string, notes: ReadonlyArray<string>) => {
    const lost = notes.filter(note => !cut.includes(note))

    return lost.length === 0 ? cut : `${cut}${mark}${lost.join('; ')}`
  },
  /** The row without its notes: what identifies a red, the same on every commit it was seen on. */
  cut: (detail: string) => detail.split(mark)[0] ?? '',
}
