import { Option, Result, Schema } from 'effect'
import { Canvas } from '../render/screen.ts'
import { Lists } from './lists.ts'
import type { Model, Msg } from './model.ts'
import { ScreenRegistry } from './screens/index.ts'
import type { Frame } from './view.ts'

/**
 * The terminal's own actions, declared once as data: the things a paired agent may do to a running `mao tui`, next
 * to the Messages each one sends. The same list is what `tui.tools` describes and `tui.call` runs, so the channel needs
 * no code the terminal does not already run for a key. (`@maocode/webmcp` makes the same bet on the page's `PageAction`.)
 *
 * A person's decisions stay out of it: the palette's approve, reject, steer, interrupt and quit rows are refused here,
 * exactly as the web channel refuses an approval, a review and the send, so an agent cannot answer a parked gate.
 */

/** One action a paired agent takes, as `tui.tools` reports it: the shape a tool catalog entry has. */
export interface TuiActionTool {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly readOnly: boolean
  readonly consequential: boolean
  readonly inputSchema: Schema.Json
}

interface TuiActionFields {
  /** `tui.screen.open`; never `tui.tools`, `tui.call` or `tui.pair`, which are the channel's own operations. */
  readonly name: string
  readonly title: string
  readonly description: string
  readonly readOnly: boolean
  readonly consequential: boolean
  readonly inputSchema: Schema.Json
}

/** A call that changes the terminal: the Messages it sends, or the text saying why its input was refused. */
interface TuiDispatchAction extends TuiActionFields {
  readonly kind: 'dispatch'
  readonly messages: (input: Schema.Json, model: Model) => ReadonlyArray<Msg> | string
}

/** A call that reads the terminal: the frame as the person sees it, and nothing dispatched. */
interface TuiReadAction extends TuiActionFields {
  readonly kind: 'read'
  readonly read: (frame: Frame) => string
}

export type TuiAction = TuiDispatchAction | TuiReadAction

/** The palette rows a person answers with: deciding a parked call, or ending the session. */
const humanOnly: ReadonlySet<string> = new Set(['approve', 'reject', 'steer-now', 'interrupt', 'quit', 'pairing'])

const asJson = Schema.decodeUnknownOption(Schema.Json)

/** The JSON Schema below a call's input, as bounded JSON: the shape `tui.tools` publishes and a catalog entry holds. */
const inputSchemaOf = (input: Schema.Top): Schema.Json => Option.getOrElse(asJson(Schema.toJsonSchemaDocument(input).schema), () => ({ type: 'object' }))

const emptyInput = inputSchemaOf(Schema.Struct({}))

const described = (action: TuiAction): TuiActionTool => ({
  name: action.name,
  title: action.title,
  description: action.description,
  readOnly: action.readOnly,
  consequential: action.consequential,
  inputSchema: action.inputSchema,
})

/**
 * Declares a dispatch action: `messages` receives the decoded input and the model the call runs against, which is what
 * lets a refusal name the screens, threads and palette rows this terminal actually offers.
 */
const dispatchAction = <S extends Schema.Top & Schema.ConstraintDecoder<unknown>>(options: {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly input: S
  readonly readOnly?: boolean
  readonly messages: (input: S['Type'], model: Model) => ReadonlyArray<Msg> | string
}): TuiAction => {
  const decode = Schema.decodeUnknownResult(options.input)
  const readOnly = options.readOnly ?? false
  return {
    kind: 'dispatch',
    name: options.name,
    title: options.title,
    description: options.description,
    readOnly,
    consequential: !readOnly,
    inputSchema: inputSchemaOf(options.input),
    messages: (input, model) =>
      Result.match(decode(input), {
        onFailure: error => `the input does not match ${options.name}: ${error.message}`,
        onSuccess: decoded => options.messages(decoded, model),
      }),
  }
}

/** Declares a read action: no input, and the frame's own text as the answer. */
const readAction = (options: {
  readonly name: string
  readonly title: string
  readonly description: string
  readonly read: (frame: Frame) => string
}): TuiAction => ({
  kind: 'read',
  name: options.name,
  title: options.title,
  description: options.description,
  readOnly: true,
  consequential: false,
  inputSchema: emptyInput,
  read: options.read,
})

/** Opens a screen this connection offers, validated against the registry the palette reads. */
const openScreen = dispatchAction({
  name: 'tui.screen.open',
  title: 'Open a terminal screen',
  description:
    'Opens one of the terminal screens this connection offers — health, checkpoints, workspaces, processes, usage, plugins, accounts, team, portals, budgets, or one a plugin declares — and loads what it reads. `tui.tools` names the screens in effect.',
  input: Schema.Struct({ screen: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)) }),
  messages: (input, model) => {
    const screens = ScreenRegistry.entries(model)
    if (!screens.some(screen => screen.id === input.screen))
      return `unknown screen ${input.screen}: this terminal offers ${screens.map(screen => screen.id).join(', ')}`
    return [{ _tag: 'ScreenOpen', id: input.screen }]
  },
})

/** Opens one thread the sidebar already lists, the same as choosing its row. */
const selectThread = dispatchAction({
  name: 'tui.thread.select',
  title: 'Select a thread',
  description:
    'Opens one thread this connection already lists, exactly as choosing its row in the sidebar; `null` opens a new thread. A thread the connection has not listed is refused rather than invented.',
  input: Schema.Struct({ thread: Schema.NullOr(Schema.String.check(Schema.isMaxLength(128))) }),
  messages: (input, model) => {
    if (input.thread === null || model.threads.some(thread => thread.id === input.thread)) return [{ _tag: 'ThreadSelect', id: input.thread }]
    const listed = model.threads.slice(0, 5).map(thread => thread.id)
    return `unknown thread ${input.thread}: the sidebar lists ${model.threads.length} threads, ${listed.join(', ')}${model.threads.length > listed.length ? ', …' : ''}`
  },
})

/** The frame as the person sees it: the one read action, and no draft or model field behind it. */
const readFrame = readAction({
  name: 'tui.frame.read',
  title: 'Read the visible frame',
  description:
    'The terminal as the person sees it now: every cell drawn on the last frame, as text. Read-only; it answers no model field the screen does not draw.',
  read: frame => Canvas.toPlainText(frame.screen),
})

/** Types into the composer without sending: the person still presses Enter. */
const typeInComposer = dispatchAction({
  name: 'tui.composer.type',
  title: 'Type into the composer',
  description: 'Appends text to the message box at the caret, as typing would. It never sends the message: the person reviews it and presses Enter.',
  input: Schema.Struct({ text: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(16_384)) }),
  messages: input => [{ _tag: 'ComposerType', text: input.text }],
})

/** Runs one palette row by its key, except the rows a person decides with. */
const runPaletteRow = dispatchAction({
  name: 'tui.palette.run',
  title: 'Run a palette action',
  description:
    'Runs one command-palette row by its key, exactly as choosing it would — new thread, the inbox, search, a screen (`screen:<id>`), a plugin’s command. The rows that decide or end something (approve, reject, steer now, interrupt, quit) are refused: a person answers those.',
  input: Schema.Struct({ action: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)) }),
  messages: (input, model) => {
    if (humanOnly.has(input.action)) return `${input.action} decides what happens in this terminal: the person presses it, not a channel.`
    const rows = Lists.palette(model, '')
    if (!rows.some(row => row.key === input.action)) return `unknown palette row ${input.action}: this terminal offers ${rows.map(row => row.key).join(', ')}`
    return [{ _tag: 'PaletteRun', key: input.action }]
  },
})

const setPanes = dispatchAction({
  name: 'tui.panes.set',
  title: 'Switch terminal panes',
  description: 'Show Threads, Transcript, or the layout that fits the terminal; toggle zooms the focused pane or swaps the full-width panes.',
  input: Schema.Struct({ mode: Schema.Literals(['auto', 'threads', 'transcript', 'toggle']) }),
  messages: (input, model) => (model.overlay._tag === 'None' ? [{ _tag: 'PanesSet', mode: input.mode }] : 'Close the overlay before switching panes.'),
})

/** Every action a paired agent may take, in the order `tui.tools` lists them. */
const tuiActions: ReadonlyArray<TuiAction> = [openScreen, selectThread, readFrame, typeInComposer, runPaletteRow, setPanes]

/** The registry the channel asks: what exists, and what one action is. */
export class TuiActions {
  static readonly list = tuiActions

  /** One action by the name `tui.tools` printed. */
  static readonly of = (name: string): TuiAction | undefined => tuiActions.find(action => action.name === name)

  /** What `tui.tools` reports: one descriptor per action, with the JSON Schema of its input. */
  static readonly describe = (): ReadonlyArray<TuiActionTool> => tuiActions.map(described)
}
