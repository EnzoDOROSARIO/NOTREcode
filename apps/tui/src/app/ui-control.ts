import {
  commandInput,
  decodeUiInput,
  defineUiCommand,
  type UiCaller,
  type UiCommand,
  type UiCommandRecord,
  type UiController,
  UiCommandRefused,
  type UiRefusalCode,
  type UiRunResult,
  type UiSnapshot,
  uiSnapshotFindings,
} from '@maocode/ui-control'
import { Deferred, Effect, Schema } from 'effect'
import { type TuiAction, TuiActions } from './actions.ts'
import { Lists } from './lists.ts'
import type { Model, Msg } from './model.ts'

/**
 * The terminal as a controller (golden rule 12): the same five pieces the page publishes -- commands, a frame, `run`,
 * `settled()` and a log -- over `apps/tui`'s own model. `tui.tools` and `tui.call` drive it, and so does a test, so the
 * channel a paired agent reaches and the keys a person presses are one path.
 *
 * A read stays a query: `tui.frame.read` answers text and changes nothing, so it is not a command.
 */

/** The rows a driver addresses by id. */
export class TuiItems {
  static readonly threads = 'threads'
  static readonly runs = 'runs'
  static readonly approvals = 'approvals'
  static readonly reviews = 'reviews'
  static readonly starters = 'starters'
  static readonly pastes = 'pastes'
}

/** The overlay the terminal has open, as an id: the palette, a screen, the keys. `None` is no overlay at all. */
const overlayOf = (model: Model): ReadonlyArray<{ readonly id: string; readonly kind: string }> =>
  model.overlay._tag === 'None' ? [] : [{ id: model.overlay._tag.toLowerCase(), kind: model.overlay._tag }]

/** The place the terminal shows: a named screen, or the thread the keys act on. */
const screenOf = (model: Model): string =>
  model.overlay._tag === 'Screen' ? `screen:${model.overlay.id}` : model.overlay._tag === 'None' ? 'thread' : model.overlay._tag.toLowerCase()

const rows = (list: string, ids: ReadonlyArray<string>, selected?: string | null) =>
  ids.map(id => (selected === undefined ? { id, list } : { id, list, selected: id === selected }))

/**
 * The terminal as a frame: where it is, the overlay it shows, what holds the keys, the rows an agent may address and how
 * much the composer holds. The composer is a length, never its text -- a snapshot travels to a paired agent and into a
 * log, and what a person typed stays in their terminal.
 */
const snapshotOf = (model: Model, revision: number): UiSnapshot => ({
  revision,
  surface: 'tui',
  place: { _tag: 'tui', screen: screenOf(model) },
  overlays: overlayOf(model),
  focus: model.focus,
  items: [
    ...rows(
      TuiItems.threads,
      model.threads.map(thread => thread.id),
      model.selected,
    ),
    ...(model.run === null ? [] : rows(TuiItems.runs, [model.run.runId])),
    ...(model.pending === null ? [] : rows(TuiItems.approvals, [model.pending.key])),
    ...(model.review === null ? [] : rows(TuiItems.reviews, [model.review.id])),
    ...(model.selected === null
      ? rows(
          TuiItems.starters,
          model.starters.map(task => task.id),
        )
      : []),
    ...rows(
      TuiItems.pastes,
      model.pastes.map((_, index) => String(index)),
    ),
  ],
  composerLength: model.composer.text.length,
  islands: {},
})

/** A terminal action no command could honor: a name `actions.ts` no longer declares. */
class TuiUiControlError extends Error {
  override readonly name = 'TuiUiControlError'
}

/** One command and the Messages a key press would send: the terminal's binding, next to its declaration. */
interface TuiCommandBinding {
  readonly command: UiCommand
  /** The Msgs a key press sends, or the text saying why the terminal refuses the input. */
  readonly messages: (input: Schema.Json, model: Model) => ReadonlyArray<Msg> | string
}

const opened = (snapshot: UiSnapshot) => snapshot.overlays.length === 0
/** An overlay is open: what `tui.screen.close` closes. */
const covered = (snapshot: UiSnapshot) => !opened(snapshot)
const listed = (list: string) => (snapshot: UiSnapshot) => snapshot.items.some(item => item.list === list)

/** What one command adds to the action it binds: the state it moves, and the frame it needs. */
interface TuiCommandSpec {
  readonly affects: ReadonlyArray<string>
  /** What the frame must show for the command to apply. Absent means always. */
  readonly when?: (snapshot: UiSnapshot) => boolean
}

const threads = `items.${TuiItems.threads}`

/**
 * One spec per dispatch action, by action name: the only part of a command `actions.ts` does not declare, because it is
 * about the frame rather than the call. An action without a spec fails at load with the row to add, instead of shipping
 * a verb no driver can replay deterministically.
 */
const specs = {
  'tui.screen.open': { affects: ['place', 'overlays'] },
  'tui.screen.close': { affects: ['place', 'overlays'], when: covered },
  'tui.thread.select': { affects: ['place', threads] },
  'tui.thread.rename': { affects: [threads] },
  'tui.thread.archive': { affects: [threads] },
  'tui.thread.restore': { affects: [threads] },
  'tui.composer.type': { affects: ['composer.length'], when: opened },
  'tui.palette.run': { affects: ['place', 'overlays', threads] },
  'tui.panes.set': { affects: ['layout.panes'], when: opened },
} satisfies { readonly [id: string]: TuiCommandSpec }

/** The dispatch actions, narrowed: `actions.ts` also declares the read whose answer no command changes. */
const dispatches = (action: TuiAction): action is TuiAction & { readonly kind: 'dispatch' } => action.kind === 'dispatch'

/** An action `actions.ts` declares without a spec here: the command it would be has no declaration. */
const missingSpec = (name: string): TuiUiControlError =>
  new TuiUiControlError(
    `the terminal action \`${name}\` has no command spec. Add it to \`specs\` in apps/tui/src/app/ui-control.ts with the state paths it changes.`,
  )

/** One dispatch action as a command, and the Messages a key press would send: one declaration, two channels. */
const fromAction = (action: TuiAction & { readonly kind: 'dispatch' }): TuiCommandBinding => {
  // SAFETY: `specs` is `satisfies { readonly [id: string]: TuiCommandSpec }`, so any key it holds is a spec; an action it
  // does not hold is the missing-spec error below, which names the row to add.
  const spec: TuiCommandSpec | undefined = specs[action.name as keyof typeof specs]
  if (spec === undefined) throw missingSpec(action.name)
  const declaration = { id: action.name, label: action.title, input: commandInput(action.schema), authority: 'any' as const, affects: spec.affects }
  return {
    command: spec.when === undefined ? defineUiCommand(declaration) : defineUiCommand({ ...declaration, when: spec.when }),
    messages: (input, model) => action.messages(input, model),
  }
}

/**
 * The terminal's commands. The ones an agent may take come from `TuiActions` -- one declaration, two channels, so a verb
 * in `tui.tools` is a command and the two lists cannot disagree. The two a person answers (ending a run, approving a
 * parked call) are commands with authority `human`: an agent is refused with `authority` instead of a policy string, and
 * the palette row a person presses is the same command. `tui.screen.close` is what keeps a screen from being a dead end:
 * the agent that opened one closes it, and `tui.composer.type` applies again once the thread is back.
 */
const commandsOf = (): ReadonlyArray<TuiCommandBinding> => [
  ...TuiActions.list.filter(dispatches).map(fromAction),
  {
    command: defineUiCommand({
      id: 'tui.interrupt',
      label: 'Interrupt the turn',
      input: commandInput(Schema.Struct({ runId: Schema.String.check(Schema.isNonEmpty()) })),
      authority: 'human',
      affects: ['items.runs'],
    }),
    // The run named has to be the one this terminal shows: the frame says whether a run is listed, and the update would
    // otherwise be asked to end a run the person never saw.
    messages: (input, model) => {
      const runId = typeof input === 'object' && input !== null && 'runId' in input && typeof input.runId === 'string' ? input.runId : ''
      if (model.run === null || model.run.runId !== runId)
        return `this terminal runs no turn ${runId === '' ? '' : `${runId} `}— press Ctrl+C on the turn you see instead`
      // The palette row a person presses: the same Msg its key sends, so the command and the keystroke cannot drift.
      return [{ _tag: 'PaletteRun', key: 'interrupt' }]
    },
  },
  {
    command: defineUiCommand({
      id: 'tui.approve',
      label: 'Approve the parked tool call',
      input: commandInput(Schema.Struct({ runId: Schema.String.check(Schema.isNonEmpty()), approval: Schema.String.check(Schema.isNonEmpty()) })),
      authority: 'human',
      affects: [`items.${TuiItems.approvals}`],
      when: listed(TuiItems.approvals),
    }),
    messages: (input, model) => {
      const approval = typeof input === 'object' && input !== null && 'approval' in input && typeof input.approval === 'string' ? input.approval : ''
      if (model.pending === null || model.pending.key !== approval) return 'this terminal waits on no such approval: read the frame again'
      return [{ _tag: 'PaletteRun', key: 'approve' }]
    },
  },
]

/** The rows of the open palette: what `tui.palette.run` may name, as a driver reads them. */
const paletteRowsOf = (model: Model): ReadonlyArray<string> => Lists.palette(model, '').map(row => row.key)

interface TuiUiControllerOptions {
  /** The terminal as it stands, read after every call. */
  readonly model: () => Model
  /** The commands the terminal declares; `tuiCommands` in the app. */
  readonly commands: () => ReadonlyArray<TuiCommandBinding>
  /** Applies a key press' Messages through the update and resolves once the frame is drawn. */
  readonly dispatch: (messages: ReadonlyArray<Msg>) => Effect.Effect<void>
}

/** A controller over the terminal: the same order as the page -- decode, authority, `when`, Messages, one revision. */
const makeController = (options: TuiUiControllerOptions): Effect.Effect<UiController> =>
  Effect.gen(function* () {
    const bindings = options.commands()
    const byId = new Map(bindings.map(binding => [binding.command.id, binding]))
    if (byId.size !== bindings.length)
      return yield* Effect.die(new TuiUiControlError('two commands share one id; the terminal looks a command up by id alone.'))
    let frame = snapshotOf(options.model(), 0)
    const log: Array<UiCommandRecord> = []
    let pending = 0
    let idle = yield* Deferred.make<void>()
    yield* Deferred.succeed(idle, undefined)

    const begin = Effect.gen(function* () {
      pending += 1
      if (pending === 1) idle = yield* Deferred.make<void>()
    })
    const end = Effect.gen(function* () {
      pending -= 1
      if (pending === 0) yield* Deferred.succeed(idle, undefined)
    })

    const refuse = (id: string, caller: UiCaller, input: Schema.Json, code: UiRefusalCode, message: string, hint: string) =>
      Effect.gen(function* () {
        log.push({ seq: log.length, id, caller, input, outcome: 'refused', refused: code, revisionBefore: frame.revision, revisionAfter: frame.revision })
        return yield* new UiCommandRefused({ code, command: id, caller, message, hint })
      })

    const body = (id: string, input: Schema.Json, caller: UiCaller): Effect.Effect<UiRunResult, UiCommandRefused> =>
      Effect.gen(function* () {
        const revisionBefore = frame.revision
        const binding = byId.get(id)
        if (binding === undefined)
          return yield* refuse(
            id,
            caller,
            input,
            'unknown-command',
            `\`${id}\` is not a command on this terminal.`,
            `Use one of: ${[...byId.keys()].join(', ')}.`,
          )
        const { command } = binding
        const decoded = yield* decodeUiInput(command, input, caller).pipe(
          Effect.catchTag('UiCommandRefused', refusal => refuse(id, caller, input, refusal.code, refusal.message, refusal.hint)),
        )
        if (!command.permits(caller))
          return yield* refuse(
            id,
            caller,
            input,
            'authority',
            `\`${id}\` is a human command, and its caller is an agent.`,
            `Ask the user to press \`${command.label}\` in the terminal, or use a command whose authority is \`any\`.`,
          )
        if (!command.allows(frame))
          return yield* refuse(
            id,
            caller,
            input,
            'precondition',
            `\`${id}\` does not apply to this frame (revision ${frame.revision}).`,
            `Bring the terminal to the state \`${id}\` declares first: \`commands()\` reports what this frame permits.`,
          )
        const messages = binding.messages(decoded, options.model())
        if (typeof messages === 'string')
          return yield* refuse(id, caller, input, 'precondition', messages, `\`commands()\` reports what revision ${frame.revision} permits.`)
        yield* options.dispatch(messages)
        const next = snapshotOf(options.model(), revisionBefore + 1)
        const findings = uiSnapshotFindings(next)
        if (findings.length > 0) return yield* Effect.die(new TuiUiControlError(`\`${id}\` published an invalid frame: ${findings.join('; ')}.`))
        const record: UiCommandRecord = { seq: log.length, id, caller, input: decoded, outcome: 'applied', revisionBefore, revisionAfter: next.revision }
        log.push(record)
        frame = next
        return { record, snapshot: frame }
      })

    return {
      commands: () => bindings.map(binding => binding.command),
      snapshot: () => Effect.sync(() => frame),
      run: (id, input, caller) => Effect.andThen(begin, body(id, input, caller)).pipe(Effect.ensuring(end)),
      settled: () => Deferred.await(idle),
      records: () => Effect.sync(() => log),
    }
  })

/** The terminal's control layer: its frame, its commands, the rows its palette offers and the controller a driver holds. */
export class TuiControl {
  /** The terminal as a `UiSnapshot`, at the revision the controller publishing it last raised. */
  static readonly snapshot = snapshotOf

  /** The commands the terminal declares, each with the Msgs a key press sends. */
  static readonly commands = commandsOf

  /** The rows of the open palette, by key: what `tui.palette.run` may name. */
  static readonly paletteRows = paletteRowsOf

  /** A controller over a running terminal. */
  static readonly make = makeController
}
