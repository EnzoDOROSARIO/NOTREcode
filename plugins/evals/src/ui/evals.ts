import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule } from '@notrecode/web-plugin'
import { buttonClasses } from '@notrecode/web-plugin/button-classes'
import { KernelClient } from '@notrecode/web-plugin/client'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { describeError } from '@notrecode/web-plugin/errors'
import { panelClasses, panelIcons, PanelParts } from '@notrecode/web-plugin/panel'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { Effect, Schema } from 'effect'
import { evalsHistory, evalsNew, evalsTasks } from '../contracts.ts'

/**
 * The Evals panel: the tasks this install can run and every stored result, one row per task × configuration with its
 * score, passes, cost and time (Braintrust's experiment rows, promptfoo's score matrix), and New eval, which writes a
 * task file to edit (`evals.new`, Linear's inline create: a name, Enter, done). An Effect UI island: it reads and writes
 * through the page's connection; running an eval stays on the CLI and agent channels, where its estimate is shown and
 * accepted first.
 */

export const EvalsMessage = UiSchema.TaggedEnum({
  Loaded: { tasks: evalsTasks.output, history: evalsHistory.output },
  Failed: { message: Schema.String },
  ClickedNew: {},
  TypedName: { value: Schema.String },
  ClickedCreate: {},
  ClickedCancel: {},
  Created: { file: Schema.String },
  CreateFailed: { message: Schema.String },
})

/** `evals.tasks` and `evals.history`, read together so the panel draws once. */
export class LoadEvals extends Command.Service<LoadEvals>()('evals-island/LoadEvals', {
  args: {},
  success: EvalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return () =>
        Effect.all([client.invoke(evalsTasks, {}), client.invoke(evalsHistory, { limit: 100 })], { concurrency: 'unbounded' }).pipe(
          Effect.match({
            onSuccess: ([tasks, history]) => EvalsMessage.Loaded({ tasks, history }),
            onFailure: error => EvalsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `evals.new { name }`: the task file to edit next. */
export class CreateEval extends Command.Service<CreateEval>()('evals-island/CreateEval', {
  args: { name: Schema.String },
  success: EvalsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient

      return ({ name }) =>
        Schema.decodeUnknownEffect(evalsNew.input)({ name }).pipe(
          Effect.flatMap(input => client.invoke(evalsNew, input)),
          Effect.match({
            onSuccess: created => EvalsMessage.Created({ file: created.file }),
            onFailure: error =>
              EvalsMessage.CreateFailed({
                message: error._tag === 'SchemaError' ? 'Use lower case letters, digits and dashes, starting with a letter.' : describeError(error),
              }),
          }),
        )
    }),
  )
}

const styles = {
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  heading: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', color: 'fg-muted' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingBlock: 1.5,
    paddingInline: 2,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  line: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', gap: 1, overflowWrap: 'anywhere' }),
  id: css.class({ fontFamily: 'mono', fontSize: 'sm', fontWeight: 'medium' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  pass: css.class({ color: 'success-ink' }),
  fail: css.class({ color: 'danger-ink' }),
  form: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-end', gap: 1 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, flex: '1 1 16rem', minWidth: 0, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    boxSizing: 'border-box',
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'sm',
  }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
}

const EvalsModel = Schema.Struct({
  tasks: evalsTasks.output,
  history: evalsHistory.output,
  loaded: Schema.Boolean,
  error: Schema.String,
  /** The New eval form: open, its name, and what the last create answered. */
  creating: Schema.Boolean,
  name: Schema.String,
  createError: Schema.String,
  created: Schema.String,
})
type EvalsModel = typeof EvalsModel.Type
type HistoryRow = EvalsModel['history'][number]

const EvalsDef = Html.component({ name: 'Evals', model: EvalsModel, message: EvalsMessage, events: IslandEvents })

const sourceOf = (source: string) => (source === 'built-in' ? 'built in' : source.includes('/.notrecode/evals/') ? 'project' : 'installation')

const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(micros < 10_000 ? 4 : 2)}`

const factsOf = (row: HistoryRow) =>
  [
    `score ${row.score.toFixed(2)}`,
    `${row.passed}/${row.runs} passed`,
    `${row.costEstimated ? '~' : ''}${dollars(row.costMicros)}`,
    `${Math.round(row.millis / 1000)} s`,
    row.model ?? 'model not recorded',
    ...(row.dry ? ['dry'] : []),
  ].join(' · ')

const historyRow = EvalsDef.fragment((h, _model: EvalsModel, row: HistoryRow) =>
  h.li
    .key(`${row.evalId}/${row.task}/${row.config}`)
    .attr('data-eval-result', `${row.evalId}/${row.task}/${row.config}`)
    .class(styles.row)
    .children(
      h.span
        .class(styles.line)
        .children(
          h.span.class(styles.id).children(row.task),
          h.span.children(row.config),
          h.span.class(row.passed === row.runs ? styles.pass : styles.fail).children(row.passed === row.runs ? 'pass' : 'fail'),
        ),
      h.span.attr('data-eval-facts', '').class(styles.facts).children(factsOf(row)),
    ),
)

const newEvalForm = EvalsDef.fragment((h, model: EvalsModel) =>
  h.div
    .attr('data-eval-new', '')
    .class(styles.section)
    .children(
      h.div.class(styles.form).children(
        h.label.class(styles.field).children(
          'Name',
          h.input
            .attr('id', 'eval-new-name')
            .attr('type', 'text')
            .attr('placeholder', 'fix-failing-test')
            .attr('autocomplete', 'off')
            .class(styles.input)
            .value(model.name)
            .on('input', ({ value }) => EvalsMessage.TypedName({ value }))
            .on('keydown', ({ key }) => (key === 'Enter' ? EvalsMessage.ClickedCreate() : key === 'Escape' ? EvalsMessage.ClickedCancel() : undefined)),
        ),
        Button(h, { props: { type: 'button', disabled: model.name.trim() === '' }, onPress: EvalsMessage.ClickedCreate() })
          .attr('data-eval-new-create', '')
          .class(classes(buttonClasses.primary, phoneTargets))
          .children('Create'),
        Button(h, { props: { type: 'button' }, onPress: EvalsMessage.ClickedCancel() })
          .attr('data-eval-new-cancel', '')
          .class(classes(buttonClasses.ghost, phoneTargets))
          .children('Cancel'),
      ),
      model.createError === '' ? [] : h.p.attr('role', 'alert').class(panelClasses.error).children(model.createError),
    ),
)

export const EvalsNoDeps = EvalsDef.make({
  init: $ =>
    $.set({ tasks: { tasks: [], skipped: [] }, history: [], loaded: false, error: '', creating: false, name: '', createError: '', created: '' }).run(
      LoadEvals.make(),
    ),
  update: {
    Loaded: ($, { tasks, history }) => $.evolve({ tasks, history, loaded: true, error: '' }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    ClickedNew: $ => $.evolve({ creating: true, createError: '', created: '' }),
    TypedName: ($, { value }) => $.evolve({ name: value, createError: '' }),
    ClickedCreate: $ => {
      const name = $.model.name.trim()
      return name === '' ? $ : $.run(CreateEval.make({ name }))
    },
    ClickedCancel: $ => $.evolve({ creating: false, name: '', createError: '' }),
    Created: ($, { file }) => $.evolve({ creating: false, name: '', created: file }).run(LoadEvals.make()),
    CreateFailed: ($, { message }) => $.evolve({ createError: message }),
  },
  view: (h, model) => {
    const tasks = model.tasks.tasks
    return h.section
      .attr('id', 'evals-panel')
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
      .children(
        PanelParts.header(h, {
          title: 'Evals',
          count: model.loaded && model.error === '' ? tasks.length : undefined,
          actions: model.creating
            ? []
            : [
                Button(h, { props: { type: 'button' }, onPress: EvalsMessage.ClickedNew() })
                  .attr('data-eval-new-open', '')
                  .class(classes(buttonClasses.primary, phoneTargets))
                  .children('New eval'),
              ],
        }),
        model.error === '' ? [] : PanelParts.error(h, { message: model.error, id: 'evals-error' }),
        model.creating ? newEvalForm(h, model) : [],
        model.created === '' ? [] : h.p.attr('data-eval-created', '').class(styles.note).children(`Wrote ${model.created}. Edit it, then estimate it.`),
        model.loaded
          ? h.div.class(styles.section).children(
              h.h2.class(styles.heading).children('Tasks'),
              h.ul
                .attr('id', 'evals-tasks')
                .class(panelClasses.list)
                .children(
                  ...tasks.map(entry =>
                    h.li
                      .key(entry.task.id)
                      .attr('data-eval-task', entry.task.id)
                      .class(styles.row)
                      .children(
                        h.span.class(styles.line).children(h.span.class(styles.id).children(entry.task.id), h.span.children(entry.task.title)),
                        h.span
                          .class(styles.facts)
                          .children(
                            `${sourceOf(entry.source)} · ${TextKit.plural({ count: entry.task.scorers.length, one: 'scorer' })} · pass at ${entry.task.threshold ?? 1}`,
                          ),
                      ),
                  ),
                  ...model.tasks.skipped.map(skip =>
                    h.li
                      .key(skip.file)
                      .attr('data-eval-skipped', skip.file)
                      .class(styles.row)
                      .children(h.span.class(styles.facts).children(`Skipped ${skip.file}: ${skip.reason}`)),
                  ),
                ),
            )
          : [],
        model.loaded
          ? h.div.class(styles.section).children(
              h.h2.class(styles.heading).children('Results'),
              model.history.length === 0
                ? h.div.attr('data-eval-results-empty', '').children(
                    PanelParts.empty(h, {
                      icon: panelIcons.inbox,
                      title: 'No eval has run yet.',
                      text: 'Run one with notre evals estimate, then notre evals run.',
                    }),
                  )
                : h.ul
                    .attr('id', 'evals-results')
                    .class(panelClasses.list)
                    .children(...model.history.map(row => historyRow(h, model, row))),
            )
          : [],
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const EvalsEvents = IslandEvents

/** Evals on Effect UI: its reads and its one write go through the page's connection. */
export const Evals = EvalsNoDeps.pipe(Component.provide([LoadEvals.layer, CreateEval.layer]))

export default { component: Evals, events: EvalsEvents } satisfies IslandModule
