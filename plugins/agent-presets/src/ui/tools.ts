import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { iconMasks, isMask } from '@maocode/web-plugin/icons'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { agentsGet } from '@maocode/agent-loop/contracts'
import { Effect, Schema } from 'effect'
import { agentPresetsList, agentPresetsResolve, agentPresetsSet } from '../contracts.ts'

/**
 * DSH's \"All tools\" control in the composer row (`thread.composer.start`): the thread's agent preset, named by what it
 * lets the agent do, and a menu to change it for this thread. Switch to a preset (`agentPresets.set`) or All tools
 * (`none`: no preset's limits); each applies from the thread's next request. A dot on the button says the thread changed
 * it. The slot hands the island its thread (`IslandParams`). A new thread has no id to keep a choice on yet: it starts on
 * the tools of the agent it will run (`agent`), and a pick is a draft the page writes when the first message creates the
 * thread, before that message's turn (`IslandEvents.ThreadSettingDrafted`).
 *
 * Owner round 37 (r37-img10) rebuilt the menu on DSH's own model picker: one line per choice at Linear's dropdown density
 * (icon, name, the check on the current one), then the details of the row under the keys or the pointer — what the
 * preset does and which tools it lets the agent call — as the picker's details pane and Raycast's list detail show
 * them. No header or footnote. The default comes first with a quiet Default mark and picks `inherit`, as dshfiles'
 * Tools menu lists the thread's own agent first and picking it clears the override: the separate Reset row is gone.
 */

const presetSetting = 'agent-presets.preset'

const inherit = 'inherit'
const none = 'none'

const Tools = Schema.Union([
  Schema.Literal('inherit'),
  Schema.Struct({
    allow: Schema.optionalKey(Schema.Array(Schema.String)),
    deny: Schema.optionalKey(Schema.Array(Schema.String)),
    rules: Schema.optionalKey(Schema.Array(Schema.Struct({ tool: Schema.String }))),
  }),
])
const Entry = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  icon: Schema.NullOr(Schema.String),
  tools: Schema.NullOr(Tools),
})
type Entry = typeof Entry.Type

const SelectedBy = Schema.Literals(['thread', 'agent', 'default', 'opted-out', 'none'])

export const Message = UiSchema.TaggedEnum({
  Loaded: {
    thread: Schema.String,
    presets: Schema.Array(Entry),
    fallback: Schema.NullOr(Schema.String),
    current: Schema.NullOr(Schema.String),
    selectedBy: SelectedBy,
  },
  Failed: { error: Schema.String },
  Toggled: { open: Schema.Boolean },
  Highlighted: { value: Schema.NullOr(Schema.String) },
  Picked: { value: Schema.String },
  Saved: {},
})

export class Load extends Command.Service<Load>()('agent-presets-tools/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const threadId = params.threadId ?? ''
      const agent = params.agent ?? ''
      // A new thread runs the agent its page picked: that agent's preset stands in for the default, as on its first turn.
      const agentPreset =
        agent === ''
          ? Effect.succeed(undefined)
          : client.invoke(agentsGet, { id: agent }).pipe(
              Effect.map(found => found.preset ?? undefined),
              Effect.orElseSucceed(() => undefined),
            )
      const resolved =
        threadId === ''
          ? Effect.flatMap(agentPreset, preset => client.invoke(agentPresetsResolve, preset === undefined ? {} : { agentPreset: preset }))
          : client.invoke(agentPresetsResolve, { threadId })
      return () =>
        Effect.all([client.invoke(agentPresetsList, {}), resolved]).pipe(
          Effect.map(([list, resolved]) =>
            Message.Loaded({
              thread: threadId,
              presets: list.presets.map(preset => ({
                id: preset.id,
                name: preset.name,
                description: preset.description,
                icon: preset.icon ?? null,
                tools: preset.tools ?? null,
              })),
              fallback: list.default,
              current: resolved.preset?.id ?? null,
              selectedBy: resolved.selectedBy,
            }),
          ),
          Effect.catch(error => Effect.succeed(Message.Failed({ error: failure(error, 'read') }))),
        )
    }),
  )
}

export class Save extends Command.Service<Save>()('agent-presets-tools/Save', { args: { preset: Schema.String }, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''
      return ({ preset }) =>
        client.invoke(agentPresetsSet, { threadId, preset }).pipe(
          Effect.as(Message.Saved()),
          Effect.catch(error => Effect.succeed(Message.Failed({ error: failure(error, 'saved') }))),
        )
    }),
  )
}

/** The refusal in the person's words, with the operation's own next step when it gave one. */
const failure = (error: unknown, action: string) => `The tools could not be ${action}: ${describeError(error)}`

/** What a preset lets the agent call, in a line: all, only some, or all but some, and how many call rules refuse. */
const toolsLine = (preset: Entry | undefined) => {
  const tools = preset?.tools
  if (tools === undefined || tools === null || tools === 'inherit') return 'Has all tools.'
  const list = (names: ReadonlyArray<string>) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`
  const rules = tools.rules?.length ?? 0
  const refuses = rules === 0 ? '' : ` Refuses ${rules === 1 ? 'one kind' : `${rules} kinds`} of call.`
  if ((tools.allow ?? []).length > 0) return `Only ${list(tools.allow ?? [])}.${refuses}`
  if ((tools.deny ?? []).length > 0) return `All tools but ${list(tools.deny ?? [])}.${refuses}`
  return `Has all tools.${refuses}`
}

const mask = {
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

const icons = {
  layers: css.class(mask, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 2 2 7l10 5 10-5-10-5z'/%3E%3Cpath d='m2 17 10 5 10-5'/%3E%3Cpath d='m2 12 10 5 10-5'/%3E%3C/svg%3E")`,
  }),
}

/** A preset's own icon (the page's masks, as its `icon` names one), else the robot every agent role wore before. */
const presetIcon = <M>(h: Html.H<M>, preset: Entry) => {
  const name = preset.icon !== null && isMask(preset.icon) ? preset.icon : 'bot'
  return h.span.class(iconMasks[name]).attr('aria-hidden', 'true').attr('data-preset-icon', preset.id).attr('data-icon', name)
}

const styles = {
  trigger: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.75,
    height: '32px',
    maxWidth: 'min(220px, 36vw)',
    paddingInline: 1,
    border: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[data-popup-open]': { backgroundColor: 'bg-hover', color: 'fg' },
    '&:disabled': { cursor: 'default', opacity: 0.6 },
    // A phone draws the wrench alone, a 44 px square: the row's words were cut to "Al" (dogfood 2026-12-05 d-phone #11).
    phone: { height: '44px', minWidth: '44px', justifyContent: 'center' },
    touch: { height: '44px' },
  }),
  // The name stays the button's label and tip on a phone, where the run state keeps its dot the same way.
  label: css.class({
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    phone: { position: 'absolute', width: '1px', height: '1px', clipPath: 'inset(50%)' },
  }),
  // The thread changed its tools: DSH's warm dot beside the name.
  dot: css.class({ flex: 'none', width: '7px', height: '7px', borderRadius: 'full', backgroundColor: 'warning-ink' }),
  positioner: css.class({ margin: 0, padding: 0, border: 0, backgroundColor: 'transparent', overflow: 'visible' }),
  popup: css.class({
    display: 'flex',
    flexDirection: 'column',
    boxSizing: 'border-box',
    width: 'min(340px, 92vw)',
    paddingBlock: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
    outline: 'none',
  }),
  entry: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1.25,
    minHeight: '36px',
    marginInline: 0.5,
    paddingInline: 1.25,
    borderRadius: 'md',
    fontSize: 'md',
    cursor: 'pointer',
    userSelect: 'none',
    outline: 'none',
    '&[data-highlighted]': { backgroundColor: 'bg-hover' },
    '&[data-disabled]': { color: 'fg-subtle', cursor: 'default' },
    phone: { minHeight: '44px' },
  }),
  entryLabel: css.class({ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  separator: css.class({ height: '1px', marginBlock: 0.5, backgroundColor: 'border' }),
  // Three lines held open so the menu does not jump as the keys move from a short description to a long one.
  detail: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minHeight: '64px', paddingInline: 1.75, paddingBlock: 0.75 }),
  detailText: css.class({ margin: 0, fontSize: 'sm' }),
  detailTools: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  badge: css.class({ flex: 'none', color: 'fg-subtle', fontSize: 'sm' }),
  mark: css.class({ flex: 'none', color: 'danger-ink', fontSize: 'sm' }),
  check: css.class({ display: 'grid', placeItems: 'center', flex: 'none', width: '16px' }),
  alert: css.class({ margin: 0, paddingInline: 1.75, paddingBlock: 0.75, color: 'danger-ink', fontSize: 'sm' }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  presets: Schema.Array(Entry),
  fallback: Schema.NullOr(Schema.String),
  current: Schema.NullOr(Schema.String),
  selectedBy: SelectedBy,
  /** What the new thread starts with before any pick (its agent's preset, else the default): Reset returns to it. */
  start: Schema.Struct({ current: Schema.NullOr(Schema.String), selectedBy: SelectedBy }),
  open: Schema.Boolean,
  /** The row under the keys or the pointer, whose details the menu shows; `null` shows the checked one. */
  highlighted: Schema.NullOr(Schema.String),
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
})

type Parts = Component.Headless.Parts<typeof Menu>

const ToolsDef = Html.component({ name: 'ThreadTools', model: Model, message: Message, events: IslandEvents })

export const ThreadToolsNoDeps = ToolsDef.make({
  init: $ =>
    $.set({
      threadId: '',
      presets: [],
      fallback: null,
      current: null,
      selectedBy: 'none',
      start: { current: null, selectedBy: 'none' },
      open: false,
      highlighted: null,
      busy: true,
      error: null,
    }).run(Load.make()),
  update: {
    Loaded: ($, { thread, presets, fallback, current, selectedBy }) => {
      const next = $.evolve({ threadId: thread, presets, fallback, current, selectedBy, start: { current, selectedBy }, busy: false, error: null })
      // A new thread's chip loads again when its agent changes: the tools follow the new agent, so no older pick stays drafted.
      return thread === '' ? next.emit(IslandEvents.ThreadSettingDrafted({ key: presetSetting, value: null })) : next
    },
    Failed: ($, { error }) => $.evolve({ busy: false, error }),
    Toggled: ($, { open }) => $.evolve({ open, highlighted: null }),
    Highlighted: ($, { value }) => $.evolve({ highlighted: value }),
    // A new thread has nowhere to write yet: the pick is a draft the page applies when the thread is created.
    Picked: ($, { value }) => {
      if ($.model.threadId !== '') return $.evolve({ open: false, busy: true, error: null }).run(Save.make({ preset: value }))
      const next =
        value === inherit
          ? $.model.start
          : value === none
            ? { current: null, selectedBy: 'opted-out' as const }
            : { current: value, selectedBy: 'thread' as const }
      return $.evolve({ ...next, open: false, error: null }).emit(
        IslandEvents.ThreadSettingDrafted({ key: presetSetting, value: value === inherit ? null : value }),
      )
    },
    Saved: $ => $.run(Load.make()),
  },
  view: (h, model) => {
    // Two tabs draw two of these: each popup is named by its thread, so a trigger opens its own.
    const suffix = model.threadId === '' ? '' : `-${model.threadId}`
    const nameOf = (id: string | null) => model.presets.find(preset => preset.id === id)?.name ?? id ?? ''
    const following = model.selectedBy === 'default' || model.selectedBy === 'none' || model.selectedBy === 'agent'
    const allTools = model.selectedBy === 'opted-out' || model.selectedBy === 'none'
    const label = allTools ? 'All tools' : nameOf(model.current)
    const changed = !following
    // What following the default runs: a new thread's start (its agent's preset), else the thread's own, else the installation's.
    const defaultId = model.threadId === '' ? (model.start.current ?? none) : following ? (allTools ? none : (model.current ?? none)) : (model.fallback ?? none)
    const chosen = allTools ? none : (model.current ?? none)
    const choice = following || chosen === defaultId ? inherit : chosen
    const rows: ReadonlyArray<{ readonly id: string; readonly preset: Entry | undefined }> = [
      ...model.presets.map(preset => ({ id: preset.id, preset })),
      { id: none, preset: undefined },
    ]
    const ordered = [...rows.filter(row => row.id === defaultId), ...rows.filter(row => row.id !== defaultId)]
    // The default row picks `inherit`: choosing it follows the default again (dshfiles: the thread's own agent clears the override).
    const valueOf = (id: string) => (id === defaultId ? inherit : id)
    // DSH's model picker: the details of the row under the keys or the pointer, else of the checked one.
    const shown = ordered.find(row => valueOf(row.id) === (model.highlighted ?? choice)) ?? ordered[0] ?? { id: none, preset: undefined }
    const items = ordered.map(row => ({ value: valueOf(row.id), label: row.preset?.name ?? 'All tools' }))
    return Menu(h, {
      key: 'thread-tools',
      props: { open: model.open, id: `thread-tools-menu${suffix}`, items, side: 'top', align: 'start', disabled: model.busy },
      onEmit: {
        Picked: ({ value }) => (value === choice ? Message.Toggled({ open: false }) : Message.Picked({ value })),
        Highlighted: ({ value }) => Message.Highlighted({ value }),
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => Message.Toggled({ open: true }),
        RequestedClose: () => Message.Toggled({ open: false }),
      },
      view: (menu: Parts) =>
        h.span.attr('data-agent-preset', chosen).children(
          menu
            .trigger({ element: h.button })
            .attr('type', 'button')
            .attr('id', `thread-tools${suffix}`)
            .attr('data-thread-tools', '')
            .attr('aria-label', `Tools for this thread: ${label}`)
            .attr('data-tip', model.error ?? (changed ? `${label}, changed for this thread` : label))
            .class(styles.trigger)
            .children(
              h.span.class(iconMasks.wrench).attr('aria-hidden', 'true'),
              h.span.class(styles.label).attr('data-part', 'tools-label').children(label),
              ...(changed ? [h.span.class(styles.dot).attr('aria-hidden', 'true')] : []),
              ...(model.error === null ? [] : [h.span.attr('role', 'alert').class(styles.mark).children('!')]),
            ),
          menu.positioner(h.div.class(styles.positioner)).children(
            menu
              .popup(h.div.class(styles.popup))
              .attr('aria-label', 'Tools for this thread')
              .children(
                menu.radioGroup({ element: h.div, value: choice }).children(
                  ...ordered.map(row => {
                    const value = valueOf(row.id)
                    return menu
                      .radioItem({ element: h.div, value })
                      .class(styles.entry)
                      .attr('data-preset-option', row.id)
                      .attr('data-default', row.id === defaultId ? '' : undefined)
                      .children(
                        row.preset === undefined ? h.span.class(icons.layers).attr('aria-hidden', 'true') : presetIcon(h, row.preset),
                        h.span.class(styles.entryLabel).children(row.preset?.name ?? 'All tools'),
                        ...(row.id === defaultId ? [h.span.class(styles.badge).children('Default')] : []),
                        h.span.class(styles.check).children(menu.radioItemIndicator({ element: h.span.class(iconMasks.check), value }) ?? []),
                      )
                  }),
                ),
                h.div.class(styles.separator),
                h.div
                  .class(styles.detail)
                  .attr('data-tools-detail', shown.id)
                  .children(
                    h.p.class(styles.detailText).children(shown.preset?.description ?? 'No preset: every tool, no limits.'),
                    ...(shown.preset === undefined ? [] : [h.p.class(styles.detailTools).children(toolsLine(shown.preset))]),
                  ),
                ...(model.error === null ? [] : [h.p.class(styles.alert).attr('role', 'alert').children(model.error)]),
              ),
          ),
        ),
    })
  },
})

/** The control on Effect UI: its reads and writes take this instance's thread (`local`), never a sibling island's. */
export const ThreadTools = ThreadToolsNoDeps.pipe(Component.provide([Load.layer, Save.layer], { local: true }))

export default { component: ThreadTools, events: IslandEvents } satisfies IslandModule
