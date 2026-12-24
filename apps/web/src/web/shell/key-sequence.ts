/**
 * Two-key "go to" sequences (`VISION.md` §10.24): `G` then `N` starts a thread, `G` then `S` opens Settings, `G` then `M` the
 * thread's Messages list. A sequence is not a chord: the keys are pressed one after the other, and the second one runs a page command exactly like a bound
 * key does (`ui-control/commands.ts` holds the rows, so a driver, a replay and a test reach the same update).
 *
 * The fold is pure and the window between the two keys is the events' own `timeStamp`, so no timer runs in the page and
 * a test drives numbers instead of waiting. It lives in the entry chunk beside the key listeners it feeds.
 */

/** Whether the event happened inside a field, where a key is text and never a shortcut. */
export const editable = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null)

/** The first key of a sequence waiting for its second: which prefix, and when it was pressed. */
export interface SequenceState {
  readonly prefix: string
  readonly at: number
}

/** Nothing waiting: also what a completed, abandoned or refused sequence leaves behind. */
export const sequenceIdle: SequenceState = { prefix: '', at: 0 }

/** How long the second key may wait: past it the prefix is stale, and the press only starts a new one. */
export const sequenceWindowMs = 1500

/** The second keys, by their uppercase name: each is a row of the sheet's "Go to" group. */
export const sequenceKeys: ReadonlyArray<string> = ['N', 'S', 'M']

/** What one press leaves: the state to keep, and the sequence it completed (undefined for every press that completes none). */
export interface SequenceResult {
  readonly state: SequenceState
  readonly keys: string | undefined
}

/**
 * One key press folded into the sequence state. A modifier held, or a press inside a field, never starts nor completes a
 * sequence, so typing "gn" in the composer stays text.
 */
export const sequenceStep = (options: {
  readonly state: SequenceState
  readonly key: string
  readonly at: number
  readonly plain: boolean
  /** The second keys answered: the page's own and the ones plugins' page commands bind (`G B`). Default the page's. */
  readonly seconds?: ReadonlyArray<string>
}): SequenceResult => {
  if (!options.plain) return { state: sequenceIdle, keys: undefined }
  // `g` starts a sequence, or restarts one that went stale: the same key twice is one prefix, not a completed sequence.
  if (options.key === 'g' || options.key === 'G') return { state: { prefix: 'G', at: options.at }, keys: undefined }
  if (options.state.prefix === 'G' && options.at - options.state.at <= sequenceWindowMs) {
    const key = options.key.toUpperCase()
    if ((options.seconds ?? sequenceKeys).includes(key)) return { state: sequenceIdle, keys: `G ${key}` }
  }
  return { state: sequenceIdle, keys: undefined }
}
