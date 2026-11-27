import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema, Stream } from 'effect'
import { Process, processesList, processesLogs, processesRestart, processesStart, processesStop } from '../contracts.ts'

/**
 * The Processes panel (`plans/ui-parity.md` §4.3): every process `processes.list` records, with Start
 * (`processes.start`), Stop (`processes.stop`) and Restart (`processes.restart`), and the output `processes.logs`
 * returns in a pane that refreshes while it is open. An Effect UI island (`effect-ui/island.ts`): it reads through the
 * page's connection and the shell gives it a palette row and a panel kind (`effect-ui/islands.ts`).
 *
 * The pane polls a unary read instead of following: `processes.follow` is a subscription and the palette only carries
 * unary calls (`plans/ui-parity.md` §8.2). `processes.logs` takes a `tail`, not a `from` offset, so each poll replaces
 * the tail it shows rather than appending to a cursor.
 */

/** Lines one poll reads from the end: what a terminal shows of a long-running dev server. */
const logTail = 200

export const ProcessesMessage = UiSchema.TaggedEnum({
  Loaded: { rows: Schema.Array(Process) },
  LoadedLogs: { name: Schema.String, text: Schema.String, cursor: Schema.Int, truncated: Schema.Boolean },
  ClickedLogs: { name: Schema.String },
  ClosedLogs: {},
  TypedName: { value: Schema.String },
  TypedCommand: { value: Schema.String },
  ClickedStart: {},
  Started: { name: Schema.String },
  ClickedStop: { name: Schema.String },
  Stopped: { name: Schema.String },
  ClickedRestart: { name: Schema.String },
  Restarted: { name: Schema.String },
  Failed: { message: Schema.String },
})

/** The processes this installation records, running ones first. */
export class LoadProcesses extends Command.Service<LoadProcesses>()('processes-island/LoadProcesses', {
  args: {},
  success: ProcessesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(processesList, {}).pipe(
          Effect.match({
            onSuccess: rows => ProcessesMessage.Loaded({ rows }),
            onFailure: error => ProcessesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `processes.logs`: the last `logTail` lines of one process and its status, also when it is stopped. */
export class LoadLogs extends Command.Service<LoadLogs>()('processes-island/LoadLogs', {
  args: { name: Schema.String },
  success: ProcessesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(processesLogs, { name, tail: logTail }).pipe(
          Effect.match({
            onSuccess: result => ProcessesMessage.LoadedLogs({ name, text: result.text, cursor: result.cursor, truncated: result.truncated }),
            onFailure: error => ProcessesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `processes.start`: idempotent by name, so a second click on a running name returns the running one. */
export class Start extends Command.Service<Start>()('processes-island/Start', {
  args: { name: Schema.String, command: Schema.String },
  success: ProcessesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name, command }: { readonly name: string; readonly command: string }) =>
        client.invoke(processesStart, { name, command }).pipe(
          Effect.match({
            onSuccess: started => ProcessesMessage.Started({ name: started.name }),
            onFailure: error => ProcessesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `processes.stop`: SIGTERM then SIGKILL on the whole group; the record and the log stay. */
export class Stop extends Command.Service<Stop>()('processes-island/Stop', {
  args: { name: Schema.String },
  success: ProcessesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(processesStop, { name }).pipe(
          Effect.match({
            onSuccess: stopped => ProcessesMessage.Stopped({ name: stopped.name }),
            onFailure: error => ProcessesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `processes.restart`: the same command, cwd, environment and ports, with the log appended. */
export class Restart extends Command.Service<Restart>()('processes-island/Restart', {
  args: { name: Schema.String },
  success: ProcessesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(processesRestart, { name }).pipe(
          Effect.match({
            onSuccess: restarted => ProcessesMessage.Restarted({ name: restarted.name }),
            onFailure: error => ProcessesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  command: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', fontFamily: 'mono', overflowWrap: 'anywhere' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  form: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
  }),
  fields: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1.5 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, flex: '1 1 200px', fontSize: 'sm', color: 'fg-muted' }),
  logs: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  log: css.class({
    margin: 0,
    padding: 1.5,
    backgroundColor: 'bg-code',
    borderRadius: 'md',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'code',
    maxHeight: '320px',
    overflow: 'auto',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
}

const ProcessesModel = Schema.Struct({
  rows: Schema.Array(Process),
  /** The process whose output the pane shows; `''` when the pane is closed. */
  logsOf: Schema.String,
  logs: Schema.String,
  logsTruncated: Schema.Boolean,
  /** The new process's name and command, as the Start form holds them until it is submitted. */
  name: Schema.String,
  command: Schema.String,
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type ProcessesModel = typeof ProcessesModel.Type
type ProcessRow = typeof Process.Type

const ProcessesDef = Html.component({ name: 'Processes', model: ProcessesModel, message: ProcessesMessage, events: IslandEvents })

/** `2026-11-26 18:02` in UTC: when the last write touched the record, the same in every reader's browser. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What the row says under its name: the state, how to reach it, and why it is not running when it is not. */
const facts = (row: ProcessRow): string => {
  const parts: Array<string> = [row.status]
  if (row.pid !== null) parts.push(`pid ${row.pid}`)
  if (row.exitCode !== null) parts.push(`exit ${row.exitCode}`)
  if (row.restarts > 0) parts.push(`${row.restarts} restart(s)`)
  parts.push(`since ${moment(row.startedAt)}`)
  return parts.join(' · ')
}

/** The output pane: the tail `processes.logs` returned, refreshed by the `logs` Subscription while it is open. */
const logsView = ProcessesDef.fragment((h, model: ProcessesModel) =>
  h.div.class(styles.logs).children(
    h.pre
      .attr('data-logs', model.logsOf)
      .class(styles.log)
      .children(model.logs === '' ? 'No output yet.' : model.logs),
    model.logsTruncated ? h.p.class(settingsNote).children('Only the end of the log is shown: older output is not in this window.') : [],
    h.div.class(styles.actions).children(
      Button(h, { props: { type: 'button' }, onPress: ProcessesMessage.ClosedLogs() })
        .attr('data-action', 'close-logs')
        .class(buttonClasses.secondarySm)
        .children('Close logs'),
    ),
  ),
)

/** One process: its state, the command it runs, its restart policy, and the three actions plus its logs. */
const rowView = ProcessesDef.fragment((h, model: ProcessesModel, row: ProcessRow) =>
  h.li
    .key(row.name)
    .class(styles.row)
    .attr('data-process', row.name)
    .children(
      h.div
        .class(styles.head)
        .children(h.span.class(styles.title).children(row.name), h.span.attr('data-status', row.status).class(styles.facts).children(facts(row))),
      h.p.class(styles.command).children(row.command),
      row.note === null ? [] : h.p.class(styles.note).children(row.note),
      h.p
        .class(settingsNote)
        .children(`${row.restart.policy === 'never' ? 'No restart' : `Restart ${row.restart.policy}, up to ${row.restart.maxRestarts}`} · ${row.log}`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ProcessesMessage.ClickedStop({ name: row.name }) })
          .attr('data-process-action', 'stop')
          .class(buttonClasses.danger)
          .children('Stop'),
        Button(h, { props: { type: 'button', disabled: model.busy || row.command === '' }, onPress: ProcessesMessage.ClickedRestart({ name: row.name }) })
          .attr('data-process-action', 'restart')
          .class(buttonClasses.primarySm)
          .children('Restart'),
        Button(h, { props: { type: 'button' }, onPress: ProcessesMessage.ClickedLogs({ name: row.name }) })
          .attr('data-process-action', 'logs')
          .class(buttonClasses.secondarySm)
          .children('Logs'),
      ),
      model.logsOf === row.name ? logsView(h, model) : [],
    ),
)

/** The Start form: both fields are needed, so Start stays disabled until they are filled. */
const startForm = ProcessesDef.fragment((h, model: ProcessesModel) =>
  h.div
    .attr('data-start-form', '')
    .class(styles.form)
    .children(
      h.div.class(styles.fields).children(
        h.label.class(styles.field).children(
          'Name',
          h.input
            .attr('id', 'process-name')
            .attr('type', 'text')
            .attr('aria-label', 'Name')
            .attr('placeholder', 'dev')
            .value(model.name)
            .on('input', ({ value }) => ProcessesMessage.TypedName({ value })),
        ),
        h.label.class(styles.field).children(
          'Command',
          h.input
            .attr('id', 'process-command')
            .attr('type', 'text')
            .attr('aria-label', 'Command')
            .attr('placeholder', 'pnpm run dev')
            .value(model.command)
            .on('input', ({ value }) => ProcessesMessage.TypedCommand({ value })),
        ),
      ),
      h.p.class(settingsNote).children('Runs under this installation’s supervisor, so it outlives a page reload and a harness restart.'),
      h.div.class(styles.actions).children(
        Button(h, {
          props: { type: 'button', disabled: model.busy || model.name.trim() === '' || model.command.trim() === '' },
          onPress: ProcessesMessage.ClickedStart(),
        })
          .attr('data-action', 'start')
          .class(buttonClasses.primarySm)
          .children('Start'),
      ),
    ),
)

export const ProcessesNoDeps = ProcessesDef.make({
  init: $ =>
    $.set({
      rows: [],
      logsOf: '',
      logs: '',
      logsTruncated: false,
      name: '',
      command: '',
      notice: '',
      error: '',
      busy: false,
    }).run(LoadProcesses.make()),
  update: {
    Loaded: ($, { rows }) => $.evolve({ rows, busy: false, error: '' }),
    LoadedLogs: ($, { name, text, truncated }) => $.evolve({ logsOf: name, logs: text, logsTruncated: truncated }),
    ClickedLogs: ($, { name }) => $.evolve({ logsOf: name, logs: '', logsTruncated: false, error: '' }).run(LoadLogs.make({ name })),
    ClosedLogs: $ => $.evolve({ logsOf: '', logs: '', logsTruncated: false }),
    TypedName: ($, { value }) => $.evolve({ name: value }),
    TypedCommand: ($, { value }) => $.evolve({ command: value }),
    ClickedStart: $ => $.evolve({ busy: true, notice: '', error: '' }).run(Start.make({ name: $.model.name.trim(), command: $.model.command.trim() })),
    Started: ($, { name }) => $.evolve({ busy: false, name: '', command: '', notice: `Started ${name}.` }).run(LoadProcesses.make()),
    ClickedStop: ($, { name }) => $.evolve({ busy: true, notice: '', error: '' }).run(Stop.make({ name })),
    Stopped: ($, { name }) => $.evolve({ busy: false, notice: `Stopped ${name}.` }).run(LoadProcesses.make()),
    ClickedRestart: ($, { name }) => $.evolve({ busy: true, notice: '', error: '' }).run(Restart.make({ name })),
    Restarted: ($, { name }) => $.evolve({ busy: false, notice: `Restarted ${name}.` }).run(LoadProcesses.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  subscriptions: ({ model }) => [
    // While a log pane is open: one unary read per tick, keyed on the process so changing it restarts the poll cleanly.
    model.logsOf === ''
      ? false
      : Subscription.make('logs', model.logsOf, name =>
          Stream.tick('2 seconds').pipe(
            Stream.mapEffect(() =>
              KernelClient.use(client =>
                client.invoke(processesLogs, { name, tail: logTail }).pipe(
                  Effect.match({
                    onSuccess: result => ProcessesMessage.LoadedLogs({ name, text: result.text, cursor: result.cursor, truncated: result.truncated }),
                    onFailure: error => ProcessesMessage.Failed({ message: describeError(error) }),
                  }),
                ),
              ),
            ),
          ),
        ),
  ],
  view: (h, model) =>
    h.section
      .attr('id', 'processes-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === ''
          ? h.p.attr('id', 'processes-error')
          : h.p.attr('id', 'processes-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'processes-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        model.rows.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error === ''
            ? h.p
                .attr('id', 'processes-empty')
                .class(settingsNote)
                .children('No process started from here yet: name a command below and Start it, or run `mao processes start <name> -- <command>`.')
            : []
          : h.ul
              .attr('id', 'processes-list')
              .class(styles.list)
              .children(...model.rows.map(row => rowView(h, model, row))),
        startForm(h, model),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ProcessesEvents = IslandEvents

/** Processes on Effect UI: its Commands and the log poll read and write through the page's connection. */
export const Processes = ProcessesNoDeps.pipe(Component.provide([LoadProcesses.layer, LoadLogs.layer, Start.layer, Stop.layer, Restart.layer]))

export default { component: Processes, events: ProcessesEvents } satisfies IslandModule
