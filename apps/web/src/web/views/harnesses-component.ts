import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import {
  type FleetMachine,
  type FleetReport,
  harnessFleetPlan,
  harnessFleetUpdate,
  type HarnessUpdatePlan,
  type HarnessUpdateReport,
  type HarnessUpdateTarget,
  harnessUpdate,
  harnessUpdatePlan,
  providerLabels,
  VersionProvider,
} from '@maocode/ai-accounts/harness'
import { Context, Effect, Schema } from 'effect'
import { inlineError, settingsPanel } from '../design/common.ts'
import { css } from '../design/css.ts'
import { describeError } from '../errors.ts'
import { KernelClient } from '../kernel-client.ts'
import { buttonClasses } from '../ui/button-classes.ts'

/**
 * Settings › Harnesses as an Effect UI component: one row per harness CLI on this machine — installed, latest, who
 * installs it — with "Update all" (one plan, one confirmation) and a per-row update. It reads and writes only through
 * `harness.*`, so a Nix- or manually-installed CLI keeps its row and the step a person runs, never a button maocode
 * cannot honour, and nothing is updated by opening the view.
 */

const stateLabels = {
  ready: 'update available',
  current: 'up to date',
  manual: 'manual',
  missing: 'not installed',
} satisfies Record<HarnessUpdateTarget['state'], string>

/**
 * What the panel says above the rows. "Everything is current" is only true when every row is; a machine whose CLIs are
 * installed by something maocode does not drive gets the counts instead, so no row's step looks like an up-to-date CLI.
 */
const summaryOf = (plan: HarnessUpdatePlan) => {
  const { ready, current, manual, missing } = plan.summary
  if (ready > 0) return `${ready} CLI${ready === 1 ? '' : 's'} can be updated now.`
  if (current === plan.targets.length) return 'Every CLI this installation can update is current.'
  const parts = [
    current > 0 ? `${current} up to date` : '',
    // `manual` covers both "another installer owns it" and "no release is known yet": the chip says which, the row's
    // hint names the step, so the summary repeats the chip rather than guessing at a reason.
    manual > 0 ? `${manual} manual` : '',
    missing > 0 ? `${missing} not installed` : '',
  ].filter(part => part !== '')
  return parts.length === 0 ? 'No harness CLI is installed on this machine.' : `Nothing to update: ${parts.join(', ')}.`
}

const styles = {
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }),
  actions: css.class({ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center' }),
  rows: css.class({ display: 'flex', flexDirection: 'column', gap: 2, margin: 0, padding: 0, listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    paddingBlock: 1.5,
    paddingInline: 2,
    phone: { paddingInline: 1.5 },
  }),
  rowHead: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }),
  name: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, fontSize: 'md' }),
  path: css.class({ color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  facts: css.class({ display: 'flex', gap: 1.5, flexWrap: 'wrap', color: 'fg-muted', fontSize: 'xs' }),
  chip: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '26px',
    paddingInline: 1,
    borderRadius: 'full',
    fontSize: 'xs',
    fontWeight: 'medium',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    '&[data-state="ready"]': { backgroundColor: 'warning-subtle', color: 'warning-ink' },
    '&[data-state="current"]': { backgroundColor: 'success-subtle', color: 'success-ink' },
  }),
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  argv: css.class({
    margin: 0,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
    fontFamily: 'mono',
    fontSize: 'sm',
    overflowWrap: 'anywhere',
    whiteSpace: 'pre-wrap',
  }),
  confirm: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    paddingBlock: 1.5,
    paddingInline: 2,
    backgroundColor: 'bg-raised',
  }),
  planRow: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    borderColor: 'border',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderRadius: 'md',
    paddingBlock: 1,
    paddingInline: 1.5,
  }),
  notice: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', whiteSpace: 'pre-wrap' }),
  machines: css.class({ display: 'flex', flexDirection: 'column', gap: 2, marginBlockStart: '2' }),
}

const HarnessesModel = Schema.Struct({
  /** The current plan: what every row is, and the planId an update runs. Absent until the first read answers. */
  plan: Schema.NullOr(harnessUpdatePlan.output),
  /** Whose update waits for its confirmation: `''` none, `*` every ready row, else one provider. */
  confirming: Schema.String,
  /** The last report, one line per CLI: what an update did, so the person sees it without reopening a log. */
  done: Schema.String,
  /** Every enrolled machine: what it would update, whether its owner granted this installation, and reachability. */
  fleet: Schema.NullOr(harnessFleetPlan.output),
  /** Why the machines could not be read, when they could not: the CLI rows stay usable either way. */
  fleetError: Schema.String,
  /** Whether the fleet confirmation is open: one approval covers every ready machine it names. */
  fleetConfirming: Schema.Boolean,
  /** The last fleet report, one line per machine. */
  fleetDone: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})

export const HarnessesMessage = UiSchema.TaggedEnum({
  Loaded: { plan: harnessUpdatePlan.output, fleet: Schema.NullOr(harnessFleetPlan.output), fleetError: Schema.String },
  FleetUpdated: { report: harnessFleetUpdate.output, fleet: harnessFleetPlan.output },
  /** An update finished: the report, and the plan and machines as they stand afterwards. */
  Updated: { report: harnessUpdate.output, plan: harnessUpdatePlan.output, fleet: harnessFleetPlan.output },
  ClickedCheck: {},
  ClickedUpdate: { provider: Schema.String },
  ClickedUpdateAll: {},
  ClickedFleetAll: {},
  ClickedConfirm: {},
  ClickedCancel: {},
  Failed: { message: Schema.String },
})
type HarnessesMessage = typeof HarnessesMessage.Type

/** A write finished: the first-run checklist and the inbox read the same operations, so they re-check on it. */
export const HarnessesEvents = UiSchema.TaggedEnum({ Changed: {} })

const failed = (error: unknown) => Effect.succeed(HarnessesMessage.Failed({ message: describeError(error) }))

type Kernel = Context.Service.Shape<typeof KernelClient>

/** Every row's state and the planId to approve: one read, no install. */
const readPanel = (client: Kernel, options: { readonly refresh: boolean }) =>
  Effect.all(
    [
      client.invoke(harnessUpdatePlan, options.refresh ? { refresh: true } : {}),
      // The machines block is a second read: a fleet that cannot be read (no grant, no channel, an older server) must
      // not blank the CLI rows this machine can still show, so its failure is carried as text in the block.
      client.invoke(harnessFleetPlan, options.refresh ? { refresh: true } : {}).pipe(
        Effect.map(fleet => ({ fleet, fleetError: '' })),
        Effect.catch(error => Effect.succeed({ fleet: null, fleetError: describeError(error) })),
      ),
    ],
    { concurrency: 'unbounded' },
  ).pipe(
    Effect.map(([plan, machines]) => HarnessesMessage.Loaded({ plan, fleet: machines.fleet, fleetError: machines.fleetError })),
    Effect.catch(error => failed(error)),
  )

/** Who installs a CLI, in the person's words: the owner the plan read from the resolved path, never a guess. */
const ownerLabels = {
  npm: 'npm',
  brew: 'Homebrew',
  nix: 'Nix',
  binary: 'its standalone installer',
  manual: 'a manual step',
} satisfies Record<HarnessUpdateTarget['installOwner'], string>

/** The move one row would make: what it reports now, and what its installer would leave behind. */
const versionMove = (target: HarnessUpdateTarget) => `${target.fromVersion ?? 'an unread version'} → ${target.targetVersion ?? 'the target version'}`

const outcomeLine = (report: HarnessUpdateReport) =>
  report.outcomes
    .map(outcome => {
      const versions = `${outcome.fromVersion ?? 'an unread version'} → ${outcome.verifiedVersion ?? outcome.targetVersion ?? 'the target version'}`
      return `${providerLabels[outcome.provider]}: ${outcome.state === 'updated' ? `updated ${versions}` : `${outcome.state} (${outcome.message})`}`
    })
    .join('\n')

/** The fleet state labels: what one machine is, in the person's words. */
const fleetStateLabels = {
  ready: 'update available',
  'nothing-to-do': 'up to date',
  'no-grant': 'no grant',
  unreachable: 'unreachable',
  unsupported: 'not updatable from here',
} satisfies Record<FleetMachine['state'], string>

/** One line per machine: what its own installer did, or why it was not asked. */
const fleetOutcomeLine = (report: FleetReport) =>
  report.outcomes.map(outcome => `${outcome.peerId} (${outcome.machineId}): ${outcome.state} — ${outcome.message}`).join('\n')

/** Every enrolled machine's row and the one confirmation that dispatches to all of them. */
const machinesBlock = (h: H, model: typeof HarnessesModel.Type, scope: string) => {
  const fleet = model.fleet
  const id = (name: string) => `${scope}-${name}`
  const ready = fleet?.machines.filter(machine => machine.state === 'ready') ?? []
  const row = (machine: FleetMachine) =>
    h.li
      .attr('data-peer', machine.peerId)
      .attr('data-state', machine.state)
      .class(styles.row)
      .children(
        h.div.class(styles.rowHead).children(
          h.div.class(styles.name).children(h.span.children(machine.peerId), h.span.class(styles.path).children(`${machine.kind} · ${machine.machineId}`)),
          h.span
            .attr('id', id(`machine-state-${machine.peerId}`))
            .attr('data-state', machine.state)
            .class(styles.chip)
            .children(fleetStateLabels[machine.state]),
        ),
        h.div
          .class(styles.facts)
          .children(
            h.span.attr('id', id(`machine-grant-${machine.peerId}`)).children(`grant ${machine.grant}`),
            h.span.children(`${machine.summary.ready} to update`),
            h.span.children(`${machine.summary.current} up to date`),
          ),
        machine.state === 'ready' || machine.state === 'nothing-to-do'
          ? null
          : h.p
              .attr('id', id(`machine-hint-${machine.peerId}`))
              .class(styles.hint)
              .children(machine.hint),
      )
  return h.div
    .attr('id', id('machines'))
    .class(styles.machines)
    .children(
      h.div.class(styles.head).children(
        h.p
          .attr('id', id('fleet-summary'))
          .class(styles.hint)
          .children(
            fleet === null
              ? 'Reading the enrolled machines…'
              : fleet.machines.length === 0
                ? 'No machine is enrolled: `mao harness peer-enroll --url ws://HOST:PORT --token-ref secret:ALIAS` names one this installation may ask to update itself.'
                : `${fleet.machines.length} machine${fleet.machines.length === 1 ? '' : 's'} enrolled, ${fleet.summary.ready} can update now.`,
          ),
        ready.length === 0
          ? null
          : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedFleetAll() })
              .attr('id', id('update-all-machines'))
              .class(buttonClasses.primarySm)
              .children(model.fleetConfirming ? `Confirm ${ready.length}` : 'Update all machines'),
      ),
      fleet === null || fleet.machines.length === 0
        ? null
        : h.ul
            .attr('id', id('machine-rows'))
            .class(styles.rows)
            .children(...fleet.machines.map(row)),
      model.fleetConfirming && fleet !== null
        ? h.div
            .attr('id', id('fleet-confirm'))
            .class(styles.confirm)
            .children(
              h.p
                .class(styles.hint)
                .children(
                  `Update ${ready.length} machine${ready.length === 1 ? '' : 's'}? Each one runs its own installer after checking the grant its owner issued here; nothing is installed from this machine.`,
                ),
              ...ready.map(machine => h.span.class(styles.hint).children(`${machine.peerId}: ${machine.hint}`)),
              h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedFleetAll() })
                  .attr('id', id('fleet-confirm-yes'))
                  .class(buttonClasses.primarySm)
                  .children(`Update ${ready.length}`),
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedCancel() })
                  .attr('id', id('fleet-confirm-no'))
                  .class(buttonClasses.secondarySm)
                  .children('Cancel'),
              ),
            )
        : null,
      model.fleetDone === '' ? null : h.pre.attr('id', id('fleet-done')).class(styles.notice).children(model.fleetDone),
    )
}

export class LoadHarnesses extends Command.Service<LoadHarnesses>()('harnesses/LoadHarnesses', {
  args: { refresh: Schema.Boolean },
  success: HarnessesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ refresh }: { readonly refresh: boolean }) => readPanel(client, { refresh })
    }),
  )
}

/** One confirmation, then one dispatch: each machine runs its own update after re-checking its owner's grant. */
export class RunFleetUpdate extends Command.Service<RunFleetUpdate>()('harnesses/RunFleetUpdate', {
  args: { planId: Schema.String },
  success: HarnessesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ planId }: { readonly planId: string }) =>
        client.invoke(harnessFleetUpdate, { planId, confirm: true as const }).pipe(
          Effect.flatMap(report => client.invoke(harnessFleetPlan, {}).pipe(Effect.map(fleet => HarnessesMessage.FleetUpdated({ report, fleet })))),
          Effect.catch(error => failed(error)),
        )
    }),
  )
}

/** One confirmation, then one update: the planId the panel printed, the rows the person approved, `confirm: true`. */
export class RunUpdate extends Command.Service<RunUpdate>()('harnesses/RunUpdate', {
  args: { planId: Schema.String, providers: Schema.NullOr(Schema.Array(VersionProvider)) },
  success: HarnessesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ planId, providers }: { readonly planId: string; readonly providers: ReadonlyArray<typeof VersionProvider.Type> | null }) =>
        Effect.gen(function* () {
          // `null` is every ready row the plan printed: the one confirmation of "Update all".
          const report = yield* client.invoke(
            harnessUpdate,
            providers === null ? { planId, confirm: true as const } : { planId, confirm: true as const, providers },
          )
          // An update that landed changed what the rows are: read the plan and the machines again before drawing them.
          const [plan, fleet] = yield* Effect.all([client.invoke(harnessUpdatePlan, {}), client.invoke(harnessFleetPlan, {})])
          yield* Effect.logDebug(`harness update: ${outcomeLine(report)}`)
          return HarnessesMessage.Updated({ report, plan, fleet })
        }).pipe(Effect.catch(error => failed(error)))
    }),
  )
}

const HarnessesDef = Html.component({
  name: 'Harnesses',
  props: Schema.Struct({ scope: Schema.optionalKey(Schema.String) }),
  model: HarnessesModel,
  message: HarnessesMessage,
  events: HarnessesEvents,
})

type H = Html.Tags<HarnessesMessage>

/** The rows a confirmation names: the ready ones, or the one pressed. */
const confirmedTargets = (plan: HarnessUpdatePlan, confirming: string) =>
  plan.targets.filter(target => target.state === 'ready' && (confirming === '*' || target.provider === confirming))

const confirmBlock = (h: H, model: typeof HarnessesModel.Type, plan: HarnessUpdatePlan) => {
  const targets = confirmedTargets(plan, model.confirming)
  if (targets.length === 0) return null
  // The rows this confirmation leaves alone, listed beside the ones it changes: their own installer owns them, so the
  // step a person runs is the whole of what this panel can offer.
  const staying = plan.targets.filter(target => target.state === 'manual')
  return h.div
    .attr('id', 'harnesses-confirm')
    .class(styles.confirm)
    .children(
      h.p
        .class(styles.hint)
        .children(
          targets.length === 1
            ? `Update ${providerLabels[targets[0]?.provider ?? 'claude']}? This runs one installer on this machine.`
            : `Update ${targets.length} CLIs? This runs one installer per CLI, one at a time.`,
        ),
      // Every row this press would change: the move, who installs it, the exact argv, and how to undo it.
      ...targets.map(target =>
        h.div
          .attr('id', `harnesses-confirm-row-${target.provider}`)
          .class(styles.planRow)
          .children(
            h.div
              .class(styles.rowHead)
              .children(
                h.span.attr('id', `harnesses-confirm-move-${target.provider}`).children(`${providerLabels[target.provider]} ${versionMove(target)}`),
                h.span.attr('id', `harnesses-confirm-owner-${target.provider}`).class(styles.hint).children(`installed by ${ownerLabels[target.installOwner]}`),
              ),
            h.pre.attr('id', `harnesses-confirm-argv-${target.provider}`).class(styles.argv).children(target.argv.join(' ')),
            h.span.class(styles.hint).children(target.effects),
            h.span.class(styles.hint).children(target.rollback),
          ),
      ),
      staying.length === 0
        ? null
        : h.div
            .attr('id', 'harnesses-confirm-staying')
            .class(styles.planRow)
            .children(
              h.p
                .class(styles.hint)
                .children(
                  staying.length === 1
                    ? `1 row stays manual: maocode does not drive its installer.`
                    : `${staying.length} rows stay manual: maocode does not drive their installers.`,
                ),
              ...staying.map(target =>
                h.div
                  .attr('id', `harnesses-confirm-manual-${target.provider}`)
                  .class(styles.facts)
                  .children(
                    h.span.children(`${providerLabels[target.provider]} · ${ownerLabels[target.installOwner]}`),
                    h.span.class(styles.hint).children(target.hint),
                  ),
              ),
            ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedConfirm() })
          .attr('id', 'harnesses-confirm-yes')
          .class(buttonClasses.primarySm)
          .children(targets.length === 1 ? 'Update this CLI' : `Update ${targets.length} CLIs`),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedCancel() })
          .attr('id', 'harnesses-confirm-no')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    )
}

export const HarnessesNoDeps = HarnessesDef.make({
  init: $ =>
    $.set({ plan: null, confirming: '', done: '', busy: false, error: '', fleet: null, fleetError: '', fleetConfirming: false, fleetDone: '' }).run(
      LoadHarnesses.make({ refresh: false }),
    ),
  update: {
    Loaded: ($, { plan, fleet, fleetError }) => $.evolve({ plan, fleet, fleetError, busy: false, confirming: '', error: '' }),
    Updated: ($, { report, plan, fleet }) =>
      $.evolve({ plan, fleet, busy: false, confirming: '', done: outcomeLine(report), error: '', fleetError: '' }).emit(HarnessesEvents.Changed()),
    ClickedCheck: $ => $.evolve({ busy: true, confirming: '', done: '', error: '', fleetConfirming: false }).run(LoadHarnesses.make({ refresh: true })),
    FleetUpdated: ($, { report, fleet }) =>
      $.evolve({ fleet, busy: false, fleetConfirming: false, fleetDone: fleetOutcomeLine(report), error: '' }).emit(HarnessesEvents.Changed()),
    // "Update all machines" asks first: one plan, one confirmation, every machine whose owner granted this installation.
    ClickedFleetAll: $ =>
      $.model.fleetConfirming && $.model.fleet !== null
        ? $.evolve({ busy: true }).run(RunFleetUpdate.make({ planId: $.model.fleet.planId }))
        : $.evolve({ fleetConfirming: true, done: '', fleetDone: '', error: '' }),
    ClickedUpdate: ($, { provider }) => $.evolve({ confirming: provider, done: '', error: '' }),
    // "Update all" asks first, then confirms: one plan, one confirmation, every ready row it printed.
    ClickedUpdateAll: $ =>
      $.model.confirming === '*' && $.model.plan !== null
        ? $.evolve({ busy: true }).run(RunUpdate.make({ planId: $.model.plan.planId, providers: null }))
        : $.evolve({ confirming: '*', done: '', error: '' }),
    // The confirmation the person just read: that row, or every ready row when the plan lists several.
    ClickedConfirm: $ => {
      const plan = $.model.plan
      if (plan === null) return $.evolve({ error: 'Preview the update first: reopen Settings › Harnesses.' })
      const targets = confirmedTargets(plan, $.model.confirming)
      if (targets.length === 0) return $.evolve({ confirming: '', error: '' })
      return $.evolve({ busy: true }).run(
        RunUpdate.make({ planId: plan.planId, providers: $.model.confirming === '*' ? null : targets.map(target => target.provider) }),
      )
    },
    ClickedCancel: $ => $.evolve({ confirming: '', fleetConfirming: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const scope = h.props.scope ?? 'harnesses'
    const id = (name: string) => `${scope}-${name}`
    const plan = model.plan
    const ready = plan?.targets.filter(target => target.state === 'ready') ?? []
    const row = (target: HarnessUpdateTarget) => {
      const state = stateLabels[target.state]
      const url = target.resolvedPath ?? target.executable
      return h.li
        .attr('data-provider', target.provider)
        .attr('data-state', target.state)
        .class(styles.row)
        .children(
          h.div.class(styles.rowHead).children(
            h.div.class(styles.name).children(h.span.children(providerLabels[target.provider]), h.span.class(styles.path).children(url)),
            h.span
              .attr('id', id(`state-${target.provider}`))
              .attr('data-state', target.state)
              .class(styles.chip)
              .children(state),
          ),
          h.div
            .class(styles.facts)
            .children(
              h.span.attr('id', id(`installed-${target.provider}`)).children(`installed ${target.fromVersion ?? '—'}`),
              h.span.attr('id', id(`latest-${target.provider}`)).children(`latest ${target.targetVersion ?? '—'}`),
              h.span.attr('id', id(`owner-${target.provider}`)).children(`owner ${target.installOwner}`),
            ),
          // A row maocode cannot drive explains itself: the step a person runs, never a button that cannot honour it.
          target.state === 'ready'
            ? h.div.class(styles.actions).children(
                Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedUpdate({ provider: target.provider }) })
                  .attr('id', id(`update-${target.provider}`))
                  .class(buttonClasses.secondarySm)
                  .children('Update'),
                h.span.class(styles.hint).children(target.effects),
              )
            : h.p
                .attr('id', id(`hint-${target.provider}`))
                .class(styles.hint)
                .children(target.hint),
          model.confirming === target.provider && plan !== null ? confirmBlock(h, model, plan) : null,
        )
    }
    return h.section
      .attr('id', scope)
      .class(settingsPanel)
      .children(
        h.div.class(styles.head).children(
          h.p
            .attr('id', id('summary'))
            .class(styles.hint)
            .children(plan === null ? 'Reading the CLI versions on this machine…' : summaryOf(plan)),
          h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedCheck() })
              .attr('id', id('check'))
              .class(buttonClasses.secondarySm)
              .children('Check for updates'),
            ready.length === 0
              ? null
              : Button(h, { props: { type: 'button', disabled: model.busy }, onPress: HarnessesMessage.ClickedUpdateAll() })
                  .attr('id', id('update-all'))
                  .class(buttonClasses.primarySm)
                  .children(model.confirming === '*' ? `Confirm ${ready.length}` : 'Update all'),
          ),
        ),
        plan === null
          ? null
          : h.ul
              .attr('id', id('rows'))
              .class(styles.rows)
              .children(...plan.targets.map(row)),
        model.confirming === '*' && plan !== null ? confirmBlock(h, model, plan) : null,
        machinesBlock(h, model, scope),
        model.done === '' ? null : h.pre.attr('id', id('done')).class(styles.notice).children(model.done),
        model.error === ''
          ? h.p.attr('id', id('error'))
          : h.p
              .attrs({ id: id('error'), role: 'alert' })
              .class(inlineError)
              .children(model.error),
      )
  },
})

/** Harnesses on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Harnesses = HarnessesNoDeps.pipe(Component.provide([LoadHarnesses.layer, RunUpdate.layer, RunFleetUpdate.layer]))
