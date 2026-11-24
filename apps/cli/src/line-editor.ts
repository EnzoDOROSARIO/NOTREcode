/**
 * The REPL's line editor as a pure reducer over key presses, so it is tested without a terminal. Effect's `Terminal`
 * delivers the keys (`readInput`, raw mode); `Prompt.text` has no history or completion, which a REPL needs.
 */
export interface EditorKey {
  readonly input: string | undefined
  readonly name: string
  readonly ctrl: boolean
  readonly meta: boolean
}

export interface EditorState {
  readonly buffer: string
  readonly cursor: number
  /** Oldest first. */
  readonly history: ReadonlyArray<string>
  /** Index into history while browsing with up/down; `history.length` means the line being edited. */
  readonly browsing: number
  /** The edited line, kept while browsing history. */
  readonly draft: string
  /** Ctrl-C on an empty line once: the next one leaves. */
  readonly armedExit: boolean
}

export type EditorAction =
  | { readonly _tag: 'Redraw' }
  | { readonly _tag: 'Submit'; readonly line: string }
  | { readonly _tag: 'Exit' }
  | { readonly _tag: 'ArmExit' }
  | { readonly _tag: 'Complete' }
  | { readonly _tag: 'None' }

const emptyEditor = (history: ReadonlyArray<string>): EditorState => ({
  buffer: '',
  cursor: 0,
  history,
  browsing: history.length,
  draft: '',
  armedExit: false,
})

const edit = (state: EditorState, buffer: string, cursor: number): EditorState => ({ ...state, buffer, cursor, armedExit: false })

const recall = (state: EditorState, index: number): EditorState => {
  const browsing = Math.max(0, Math.min(state.history.length, index))
  const buffer = browsing === state.history.length ? state.draft : (state.history[browsing] ?? '')
  return { ...state, browsing, buffer, cursor: buffer.length, draft: state.browsing === state.history.length ? state.buffer : state.draft }
}

/** One key press: the next state and what the REPL must do (redraw, submit the line, leave, complete). */
const editorStep = (state: EditorState, key: EditorKey): { readonly state: EditorState; readonly action: EditorAction } => {
  const before = state.buffer.slice(0, state.cursor)
  const after = state.buffer.slice(state.cursor)
  if (key.ctrl && key.name === 'c') {
    if (state.buffer.length > 0) return { state: { ...edit(state, '', 0), browsing: state.history.length, draft: '' }, action: { _tag: 'Redraw' } }
    if (state.armedExit) return { state, action: { _tag: 'Exit' } }
    return { state: { ...state, armedExit: true }, action: { _tag: 'ArmExit' } }
  }
  if (key.ctrl && key.name === 'd') return state.buffer.length === 0 ? { state, action: { _tag: 'Exit' } } : { state, action: { _tag: 'None' } }
  switch (key.name) {
    case 'return':
    case 'enter': {
      const line = state.buffer
      const history = line.trim().length === 0 || state.history[state.history.length - 1] === line ? state.history : [...state.history, line]
      return { state: emptyEditor(history), action: { _tag: 'Submit', line } }
    }
    case 'backspace':
      return state.cursor === 0
        ? { state, action: { _tag: 'None' } }
        : { state: edit(state, before.slice(0, -1) + after, state.cursor - 1), action: { _tag: 'Redraw' } }
    case 'delete':
      return { state: edit(state, before + after.slice(1), state.cursor), action: { _tag: 'Redraw' } }
    case 'left':
      return { state: { ...state, cursor: Math.max(0, state.cursor - 1) }, action: { _tag: 'Redraw' } }
    case 'right':
      return { state: { ...state, cursor: Math.min(state.buffer.length, state.cursor + 1) }, action: { _tag: 'Redraw' } }
    case 'home':
      return { state: { ...state, cursor: 0 }, action: { _tag: 'Redraw' } }
    case 'end':
      return { state: { ...state, cursor: state.buffer.length }, action: { _tag: 'Redraw' } }
    case 'up':
      return { state: recall(state, state.browsing - 1), action: { _tag: 'Redraw' } }
    case 'down':
      return { state: recall(state, state.browsing + 1), action: { _tag: 'Redraw' } }
    case 'tab':
      return { state, action: { _tag: 'Complete' } }
  }
  if (key.ctrl && key.name === 'a') return { state: { ...state, cursor: 0 }, action: { _tag: 'Redraw' } }
  if (key.ctrl && key.name === 'e') return { state: { ...state, cursor: state.buffer.length }, action: { _tag: 'Redraw' } }
  if (key.ctrl && key.name === 'u') return { state: edit(state, after, 0), action: { _tag: 'Redraw' } }
  if (key.ctrl && key.name === 'k') return { state: edit(state, before, state.cursor), action: { _tag: 'Redraw' } }
  if (key.ctrl && key.name === 'w') {
    const trimmed = before.replace(/\S+\s*$/u, '')
    return { state: edit(state, trimmed + after, trimmed.length), action: { _tag: 'Redraw' } }
  }
  if (key.ctrl || key.meta || key.input === undefined || key.input.length === 0) return { state, action: { _tag: 'None' } }
  // Printable input, including a pasted run of characters; control characters other than tab are dropped.
  const text = [...key.input].filter(char => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) !== 0x7f).join('')
  if (text.length === 0) return { state, action: { _tag: 'None' } }
  return { state: edit(state, before + text + after, state.cursor + text.length), action: { _tag: 'Redraw' } }
}

/** Completes the word under the cursor to the longest common prefix of the candidates. */
const completeWith = (state: EditorState, candidates: ReadonlyArray<string>): EditorState => {
  const before = state.buffer.slice(0, state.cursor)
  const word = /\S*$/u.exec(before)?.[0] ?? ''
  const matching = candidates.filter(candidate => candidate.startsWith(word))
  const [first] = matching
  if (first === undefined) return state
  let prefix = first
  for (const candidate of matching) while (!candidate.startsWith(prefix)) prefix = prefix.slice(0, -1)
  const completed = matching.length === 1 ? `${prefix} ` : prefix
  const start = before.length - word.length
  return edit(state, before.slice(0, start) + completed + state.buffer.slice(state.cursor), start + completed.length)
}

/** The ANSI sequence that redraws the prompt line with the cursor in place. */
const renderLine = (prompt: string, state: EditorState) => {
  const back = state.buffer.length - state.cursor
  return `\r\u001b[2K${prompt}${state.buffer}${back > 0 ? `\u001b[${back}D` : ''}`
}

/** The editor as one namespace: an empty state, the key reducer, tab completion and the redraw sequence. */
export const lineEditor = { empty: emptyEditor, step: editorStep, complete: completeWith, render: renderLine }
