import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Layer, Option, Schema } from 'effect'
import { ListedRule, policiesCheck, policiesList, policiesRemove } from '../contracts.ts'

/**
 * The Policies panel (`plans/work/plugin-ui.md` §7, row `policies`): the deny rules in force, read with `policies.list`,
 * with the scope each one comes from (`config` or `saved`) and its effect (`on`/`off`); a Check box that dry-runs one
 * operation id through `policies.check` and names the rule that would decide the call, and why; and Remove, which asks a
 * second time and then runs `policies.remove` with `confirm: true`.
 *
 * Read-mostly on purpose. Saving a rule stays a command (`mao policies save …`), and so does adding an installation rule
 * (the configuration): a rule the page could write is a rule an agent could talk the page into writing, while a policy
 * only binds the agent as long as a person holds it (`contracts.ts`, `policies.save`). For the same reason a `config`
 * rule offers no Remove at all: deleting a row the panel did not create would be a silent no-op.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads and writes through the page's own connection, and the shell
 * gives it a palette row and a panel kind (`ui-metadata.ts`, loaded only when the panel is first opened).
 */

/** What `policies.check` answers, with the operation id it was asked about: a decision belongs to that one question. */
const Decision = Schema.Struct({
  tool: Schema.String,
  denied: Schema.Boolean,
  rule: Schema.NullOr(Schema.String),
  reason: Schema.NullOr(Schema.String),
})

/** The call's input as a person types it: JSON text, decoded once at the boundary, never passed on as a string. */
const CallInput = Schema.fromJsonString(Schema.Json)

export const PoliciesMessage = UiSchema.TaggedEnum({
  Loaded: { rules: Schema.Array(ListedRule) },
  Failed: { message: Schema.String },
  TypedTool: { value: Schema.String },
  TypedCallInput: { value: Schema.String },
  ClickedCheck: {},
  Checked: { decision: Decision },
  /** The typed input is not JSON, so no call was made and the answer says what to fix. */
  BadInput: { message: Schema.String },
  ClickedRemove: { name: Schema.String },
  CancelledRemove: {},
  ClickedConfirmRemove: { name: Schema.String },
  Removed: { name: Schema.String },
})

/** The rules `policies.list` returns: every one, in the order it listed them. */
export class LoadPolicies extends Command.Service<LoadPolicies>()('policies-island/LoadPolicies', {
  args: {},
  success: PoliciesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        client.invoke(policiesList, {}).pipe(
          Effect.match({
            onSuccess: answer => PoliciesMessage.Loaded({ rules: answer.rules }),
            onFailure: error => PoliciesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/**
 * `policies.check`: would a call of this operation or tool, with this input, be denied — by which rule. A dry run, so
 * neither a policy nor an approval fires; the typed JSON is decoded here, where a bad paste gets an answer.
 */
export class CheckPolicy extends Command.Service<CheckPolicy>()('policies-island/CheckPolicy', {
  args: { tool: Schema.String, callInput: Schema.String },
  success: PoliciesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const check = (tool: string, text: string) => {
        const trimmed = text.trim()
        if (trimmed === '')
          return client.invoke(policiesCheck, { tool }).pipe(
            Effect.match({
              onSuccess: answer => PoliciesMessage.Checked({ decision: { tool, ...answer } }),
              onFailure: error => PoliciesMessage.Failed({ message: describeError(error) }),
            }),
          )
        const parsed = Schema.decodeUnknownOption(CallInput)(trimmed)
        if (Option.isNone(parsed))
          return Effect.succeed(
            PoliciesMessage.BadInput({
              message: `The call input is not JSON: ${trimmed}. Write it as JSON (\`{"command":"git push --force"}\`) or leave it empty.`,
            }),
          )
        const arguments_ = parsed.value
        return client.invoke(policiesCheck, { tool, arguments: arguments_ }).pipe(
          Effect.match({
            onSuccess: answer => PoliciesMessage.Checked({ decision: { tool, ...answer } }),
            onFailure: error => PoliciesMessage.Failed({ message: describeError(error) }),
          }),
        )
      }
      return ({ tool, callInput }: { readonly tool: string; readonly callInput: string }) => check(tool, callInput)
    }),
  )
}

/** Remove asks a person first, in the page dialog: the rule stops applying at once, to every call. */
export class AskRemovePolicy extends Command.Service<AskRemovePolicy>()('policies-island/AskRemovePolicy', {
  args: { name: Schema.String },
  success: PoliciesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ name }: { readonly name: string }) =>
        askPerson<typeof PoliciesMessage.Type>(dialogs, {
          plugin: 'policies',
          title: 'Remove this rule?',
          body: `“${name}” stops applying now, to every call.`,
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: PoliciesMessage.ClickedConfirmRemove({ name }),
          no: PoliciesMessage.CancelledRemove(),
          busy: message => PoliciesMessage.Failed({ message }),
        })
    }),
  )
}

/** `policies.remove`: after a person's yes, with the `confirm: true` the operation requires. */
export class RemovePolicy extends Command.Service<RemovePolicy>()('policies-island/RemovePolicy', {
  args: { name: Schema.String },
  success: PoliciesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ name }: { readonly name: string }) =>
        client.invoke(policiesRemove, { name, confirm: true }).pipe(
          Effect.match({
            onSuccess: answer =>
              answer.removed
                ? PoliciesMessage.Removed({ name })
                : PoliciesMessage.Failed({
                    message: `No saved policy is called “${name}” any more: an installation rule is changed in the configuration, not here.`,
                  }),
            onFailure: error => PoliciesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  item: css.class({ paddingBlock: 1.25, paddingInline: 1.75, '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  name: css.class({ fontWeight: 'medium', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', overflowWrap: 'anywhere' }),
  reason: css.class({ margin: 0, color: 'fg', fontSize: 'sm', overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 0.5, marginTop: 0.75 }),
  check: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '28px',
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
  }),
  decision: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.5,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    '&[data-policies-denied="true"]': { borderColor: 'danger' },
  }),
  verdict: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
}

const PoliciesModel = Schema.Struct({
  rules: Schema.Array(ListedRule),
  /** The operation id or tool name in the Check box, as typed; `''` until someone types one. */
  tool: Schema.String,
  /** The call's input in the Check box, as typed: JSON text, decoded when Check runs. */
  callInput: Schema.String,
  /** What `policies.check` answered for the last Check; null until one ran. */
  decision: Schema.NullOr(Decision),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type PoliciesModel = typeof PoliciesModel.Type
type PolicyRow = typeof ListedRule.Type
type Decision = typeof Decision.Type

const PoliciesDef = Html.component({ name: 'Policies', model: PoliciesModel, message: PoliciesMessage, events: IslandEvents })

/** What a row says under its name: what it covers, what it matches, where it comes from and whether it applies. */
const facts = (rule: PolicyRow): string =>
  [rule.tool, rule.match === '' ? 'every call' : `/${rule.match}/`, rule.source, rule.enabled ? 'on' : 'off'].join(' · ')

/** One rule: its name, the facts a reader needs to predict it, its reason, and the one action a saved rule offers. */
const rowView = PoliciesDef.fragment((h, model: PoliciesModel, rule: PolicyRow) =>
  h.li
    .key(rule.name)
    .attr('data-policy', rule.name)
    .attr('data-policy-source', rule.source)
    .attr('data-policy-effect', rule.enabled ? 'on' : 'off')
    .class(styles.item)
    .children(
      h.div
        .class(styles.head)
        .children(h.span.class(styles.name).children(rule.name), h.span.attr('data-policy-facts', rule.name).class(styles.facts).children(facts(rule))),
      rule.reason === '' ? [] : h.p.attr('data-policy-reason', rule.name).class(styles.reason).children(rule.reason),
      // An installation rule is changed in the configuration: a button here could only pretend.
      rule.source === 'config'
        ? h.p.attr('data-policy-locked', rule.name).class(panelClasses.note).children('Installation rule: change it in the configuration, not here.')
        : h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.busy }, onPress: PoliciesMessage.ClickedRemove({ name: rule.name }) })
              .attr('data-policy-remove', rule.name)
              .class(buttonClasses.dangerGhost)
              .children('Remove'),
          ),
    ),
)

/** What the last Check decided and why: the rule that would refuse the call, or that nothing would. */
const decisionView = PoliciesDef.fragment((h, decision: Decision) =>
  h.div
    .attr('data-policies-decision', '')
    .attr('data-policies-denied', String(decision.denied))
    .attr('data-policies-rule', decision.rule ?? '')
    .class(styles.decision)
    .children(
      decision.denied
        ? [
            h.p
              .attr('data-policies-verdict', '')
              .class(styles.verdict)
              .children(`Denied by policy “${decision.rule ?? ''}” for ${decision.tool}`),
            h.p
              .attr('data-policies-why', '')
              .class(panelClasses.note)
              .children(decision.reason ?? ''),
          ]
        : h.p.attr('data-policies-verdict', '').class(styles.verdict).children(`Allowed: no enabled policy denies ${decision.tool}.`),
    ),
)

export const PoliciesNoDeps = PoliciesDef.make({
  init: $ => $.set({ rules: [], tool: '', callInput: '', decision: null, notice: '', error: '', busy: false }).run(LoadPolicies.make()),
  update: {
    Loaded: ($, { rules }) => $.evolve({ rules, busy: false, error: '' }),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
    // A new question makes the old answer stale: the decision shown is always the one for the id in the box.
    TypedTool: ($, { value }) => $.evolve({ tool: value, decision: null }),
    TypedCallInput: ($, { value }) => $.evolve({ callInput: value, decision: null }),
    ClickedCheck: $ => $.evolve({ busy: true, notice: '', error: '' }).run(CheckPolicy.make({ tool: $.model.tool.trim(), callInput: $.model.callInput })),
    Checked: ($, { decision }) => $.evolve({ decision, busy: false, error: '' }),
    BadInput: ($, { message }) => $.evolve({ busy: false, decision: null, error: message }),
    ClickedRemove: ($, { name }) => $.evolve({ notice: '', error: '' }).run(AskRemovePolicy.make({ name })),
    CancelledRemove: $ => $.evolve({ error: '' }),
    ClickedConfirmRemove: ($, { name }) => $.evolve({ busy: true, notice: '', error: '' }).run(RemovePolicy.make({ name })),
    Removed: ($, { name }) =>
      $.evolve({
        busy: false,
        notice: `Removed “${name}”: the rule stops applying now, to every call.`,
        rules: $.model.rules.filter(rule => rule.name !== name),
      }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'policies-panel')
      .attr('aria-busy', String(model.busy))
      .attr('data-panel-page', '')
      .class(classes(panelClasses.pageLane, phoneTargets))
      .children(
        PanelParts.header(h, {
          title: 'Policies',
          count: model.error === '' ? model.rules.length : undefined,
          subtitle: 'Rules that refuse a call outright, whatever its approval mode says.',
        }),
        h.p
          .class(panelClasses.note)
          .children(
            'Saving a rule stays a command: `mao policies save <name> --tool <operation> --match <regex> --reason <why>`, and only a person can run it.',
          ),
        model.error === '' ? h.p.attr('id', 'policies-error') : PanelParts.error(h, { message: model.error, id: 'policies-error' }),
        model.notice === ''
          ? []
          : h.p.attr('id', 'policies-notice').attr('data-policies-notice', '').attr('role', 'status').class(panelClasses.note).children(model.notice),
        model.rules.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error === ''
            ? h.div.attr('data-policies-empty', '').children(
                PanelParts.empty(h, {
                  icon: panelIcons.check,
                  title: 'No policy yet',
                  text: 'Nothing is denied, and every call keeps the verdict its approval mode gives it. `mao policies save` adds one.',
                }),
              )
            : []
          : h.ul
              .attr('data-policies-list', '')
              .class(panelClasses.list)
              .children(...model.rules.map(rule => rowView(h, model, rule))),
        h.div
          .attr('data-policies-check-box', '')
          .class(styles.check)
          .children(
            h.label.class(styles.field).children(
              'Operation or agent tool',
              h.input
                .attr('data-policies-check-tool', '')
                .attr('type', 'search')
                .attr('aria-label', 'Operation or agent tool to check')
                .attr('placeholder', 'shell.run or shell_run')
                .class(styles.input)
                .value(model.tool)
                .on('input', ({ value }) => PoliciesMessage.TypedTool({ value })),
            ),
            h.label.class(styles.field).children(
              'Call input, as JSON (optional)',
              h.input
                .attr('data-policies-check-input', '')
                .attr('type', 'text')
                .attr('aria-label', 'The call input as JSON, which the policy matches')
                .attr('placeholder', '{"command":"git push origin main --force"}')
                .class(styles.input)
                .value(model.callInput)
                .on('input', ({ value }) => PoliciesMessage.TypedCallInput({ value })),
            ),
            h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.busy || model.tool.trim() === '' }, onPress: PoliciesMessage.ClickedCheck() })
                .attr('data-policies-check', '')
                .class(buttonClasses.secondarySm)
                .children('Check'),
            ),
            model.decision === null ? [] : decisionView(h, model.decision),
          ),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const PoliciesEvents = IslandEvents

/** Policies on Effect UI: its two reads and its one write go through the page's connection. */
export const Policies = PoliciesNoDeps.pipe(
  Component.provide([LoadPolicies.layer, CheckPolicy.layer, RemovePolicy.layer, AskRemovePolicy.layer.pipe(Layer.provide(PageDialog.layer))]),
)

export default { component: Policies, events: PoliciesEvents } satisfies IslandModule
