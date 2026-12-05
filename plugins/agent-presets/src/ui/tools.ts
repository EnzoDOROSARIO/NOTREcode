import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { agentsGet } from '@maocode/agent-loop/contracts'
import { Effect, Schema } from 'effect'
import { agentPresetsList, agentPresetsResolve, agentPresetsSet } from '../contracts.ts'

/**
 * DSH's \"All tools\" control in the composer row (`thread.composer.start`): the thread's agent preset, named by what it
 * lets the agent do, and a popover to change it for this thread. Switch to a preset (`agentPresets.set`), All tools
 * (`none`: no preset's limits), or Reset to the installation default (`inherit`); each applies from the thread's next
 * request. A dot on the button says the thread changed it. The slot hands the island its thread (`IslandParams`). A new
 * thread has no id to keep a choice on yet: it starts on the tools of the agent it will run (`agent`), and a pick is a
 * draft the page writes when the first message creates the thread, before that message's turn
 * (`IslandEvents.ThreadSettingDrafted`).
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
const Entry = Schema.Struct({ id: Schema.String, name: Schema.String, description: Schema.String, tools: Schema.NullOr(Tools) })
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
  wrench: css.class(mask, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z'/%3E%3C/svg%3E")`,
  }),
  bot: css.class(mask, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='4' y='8' width='16' height='12' rx='2'/%3E%3Cpath d='M12 4v4'/%3E%3Cpath d='M9 13v2'/%3E%3Cpath d='M15 13v2'/%3E%3Cpath d='M2 14h2'/%3E%3Cpath d='M20 14h2'/%3E%3C/svg%3E")`,
  }),
  layers: css.class(mask, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 2 2 7l10 5 10-5-10-5z'/%3E%3Cpath d='m2 17 10 5 10-5'/%3E%3Cpath d='m2 12 10 5 10-5'/%3E%3C/svg%3E")`,
  }),
  reset: css.class(mask, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 12a9 9 0 1 0 3-6.7L3 8'/%3E%3Cpath d='M3 3v5h5'/%3E%3C/svg%3E")`,
  }),
  check: css.class(mask, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M20 6 9 17l-5-5'/%3E%3C/svg%3E")`,
  }),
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
  head: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, paddingInline: 1.75, paddingTop: 1, paddingBottom: 1.25 }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  text: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  heading: css.class({ paddingInline: 1.75, paddingTop: 1, paddingBottom: 0.5, color: 'fg-subtle', fontSize: 'sm' }),
  separator: css.class({ height: '1px', marginBlock: 0.5, backgroundColor: 'border' }),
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
  handle: css.class({ flex: 'none', color: 'fg-muted', fontFamily: 'mono', fontSize: 'sm' }),
  check: css.class({ display: 'grid', placeItems: 'center', flex: 'none', width: '16px' }),
  foot: css.class({ margin: 0, paddingInline: 1.75, paddingTop: 0.75, paddingBottom: 0.5, color: 'fg-muted', fontSize: 'sm' }),
  alert: css.class({ margin: 0, paddingInline: 1.75, paddingBottom: 0.5, color: 'danger-ink', fontSize: 'sm' }),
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
    Toggled: ($, { open }) => $.evolve({ open }),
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
    const runsAs = model.fallback === null ? 'Runs with no preset' : `Runs as ${nameOf(model.fallback)}`
    const choice = allTools ? none : (model.current ?? none)
    const items = [
      ...model.presets.map(preset => ({ value: preset.id, label: preset.name })),
      { value: none, label: 'All tools' },
      { value: inherit, label: 'Reset', disabled: following },
    ]
    return Menu(h, {
      key: 'thread-tools',
      props: { open: model.open, id: `thread-tools-menu${suffix}`, items, side: 'top', align: 'start', disabled: model.busy },
      onEmit: {
        Picked: ({ value }) => Message.Picked({ value }),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
        RequestedOpen: () => Message.Toggled({ open: true }),
        RequestedClose: () => Message.Toggled({ open: false }),
      },
      view: (menu: Parts) =>
        h.span.attr('data-agent-preset', allTools ? none : (model.current ?? none)).children(
          menu
            .trigger({ element: h.button })
            .attr('type', 'button')
            .attr('id', `thread-tools${suffix}`)
            .attr('data-thread-tools', '')
            .attr('aria-label', `Tools for this thread: ${label}`)
            .attr('data-tip', model.error ?? (changed ? `${label}, changed for this thread` : label))
            .class(styles.trigger)
            .children(
              h.span.class(icons.wrench).attr('aria-hidden', 'true'),
              h.span.class(styles.label).attr('data-part', 'tools-label').children(label),
              ...(changed ? [h.span.class(styles.dot).attr('aria-hidden', 'true')] : []),
              ...(model.error === null ? [] : [h.span.attr('role', 'alert').class(styles.handle).children('!')]),
            ),
          menu.positioner(h.div.class(styles.positioner)).children(
            menu
              .popup(h.div.class(styles.popup))
              .attr('aria-label', 'Tools for this thread')
              .children(
                h.div
                  .class(styles.head)
                  .children(
                    h.p.class(styles.title).children('Tools for this thread'),
                    h.p.class(styles.text).children(`${runsAs}${changed ? ', with its tools changed for this thread.' : '.'}`),
                    h.p.class(styles.text).children(allTools ? 'Has all tools.' : toolsLine(model.presets.find(preset => preset.id === model.current))),
                  ),
                h.div.class(styles.separator),
                ...(model.presets.length === 0 ? [] : [h.div.class(styles.heading).children('Switch to')]),
                menu.radioGroup({ element: h.div, value: choice }).children(
                  ...model.presets.map(preset =>
                    menu
                      .radioItem({ element: h.div, value: preset.id })
                      .class(styles.entry)
                      .attr('data-preset-option', preset.id)
                      .attr('data-tip', preset.description)
                      .children(
                        h.span.class(icons.bot).attr('aria-hidden', 'true'),
                        h.span.class(styles.entryLabel).children(`${preset.name}'s tools`),
                        h.span.class(styles.handle).children(`@${preset.id}`),
                        h.span.class(styles.check).children(menu.radioItemIndicator({ element: h.span.class(icons.check), value: preset.id }) ?? []),
                      ),
                  ),
                  menu
                    .radioItem({ element: h.div, value: none })
                    .class(styles.entry)
                    .attr('data-preset-option', none)
                    .children(
                      h.span.class(icons.layers).attr('aria-hidden', 'true'),
                      h.span.class(styles.entryLabel).children('All tools'),
                      h.span.class(styles.check).children(menu.radioItemIndicator({ element: h.span.class(icons.check), value: none }) ?? []),
                    ),
                ),
                h.div.class(styles.separator),
                menu
                  .item({ element: h.div, value: inherit })
                  .class(styles.entry)
                  .attr('data-preset-option', inherit)
                  .children(
                    h.span.class(icons.reset).attr('aria-hidden', 'true'),
                    h.span.class(styles.entryLabel).children(model.fallback === null ? 'Reset to the default' : `Reset to ${nameOf(model.fallback)}'s tools`),
                  ),
                h.div.class(styles.separator),
                ...(model.error === null ? [] : [h.p.class(styles.alert).attr('role', 'alert').children(model.error)]),
                h.p.class(styles.foot).children(model.threadId === '' ? 'Applies from the first message.' : "Applies from this thread's next request."),
              ),
          ),
        ),
    })
  },
})

/** The control on Effect UI: its reads and writes take this instance's thread (`local`), never a sibling island's. */
export const ThreadTools = ThreadToolsNoDeps.pipe(Component.provide([Load.layer, Save.layer], { local: true }))

export default { component: ThreadTools, events: IslandEvents } satisfies IslandModule
