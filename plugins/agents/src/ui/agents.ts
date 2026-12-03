import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button, Menu } from '@effect/ui-kit'
import { AgentInfo, agentsList } from '@maocode/agent-loop/contracts'
import { agentPresetsList } from '@maocode/agent-presets/contracts'
import { css } from '@maocode/design/css'
import { modelsList } from '@maocode/models/contracts'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, inlineError, phoneTargets, truncate } from '@maocode/web-plugin/design'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Clock, Effect, Layer, Schema } from 'effect'
import {
  AgentGlyph,
  agentGlyphNames,
  type AgentDraft,
  AgentEvent,
  agentLimits,
  agentsEnable,
  agentsEvents,
  agentsRemove,
  agentsSave,
  agentsThreads,
  AgentThread,
  builtInHandle,
} from '../contracts.ts'
import { chromeMasks, glyphMasks } from './agent-glyphs.ts'

/**
 * The Agents panel, ported from `@dshfiles/agents` (`agents-panel.tsx`, `agent-list.tsx`, `agent-editor-form.tsx`,
 * `agent-editor-machine.ts`, `agent-tone.tsx`; MIT) onto Effect UI. A list of saved agents (glyph tile, name, `@handle`,
 * an on/off switch, a row menu, model · effort · description) beside the editor of the selected one: its header (glyph,
 * name, `@handle · N threads · used X ago`, the switch, Start thread, a menu) and three tabs: Settings (Identity,
 * Instructions, Model and tools), Threads (the threads it ran in) and Events (its history).
 *
 * Every read is `agents.list`, `models.list`, `agentPresets.list`, `agents.threads` or `agents.events`; every change is
 * `agents.save`, `agents.enable` or `agents.remove`, so a person here and an agent or `mao agents …` change the same
 * agents. Start thread asks the shell for a new thread tab with the agent picked (`OpenPanel { kind: 'thread' }`).
 */

const toneCount = 6
const efforts = ['low', 'medium', 'high'] as const

/** The slot an agent with no chosen colour paints with: a stable hash of its handle, so it keeps one colour everywhere. */
const toneOf = (agent: { readonly handle: string; readonly tone: number | null }): number =>
  agent.tone ?? [...agent.handle].reduce((hash, char) => (hash * 31 + (char.codePointAt(0) ?? 0)) % 9_973, 7) % toneCount

/** A name as a mentionable handle (DSH's `Agents.handleFrom`), or `agent` when nothing usable is left. */
const handleFrom = (name: string): string => {
  const slug = name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '')
    .slice(0, 32)
  return /^[a-z][a-z0-9-]{0,31}$/u.test(slug) ? slug : 'agent'
}

/** `3/60`, `1,204/8,000`: what a field holds against its bound. */
const counter = (length: number, max: number): string => `${length.toLocaleString('en-US')}/${max.toLocaleString('en-US')}`

const plural = (count: number, word: string): string => `${String(count)} ${word}${count === 1 ? '' : 's'}`

/** `now`, `5m ago`, `3h ago`, `23d ago`: the short age DSH writes beside a date. */
const ago = (at: number, now: number): string => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${String(minutes)}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${String(hours)}h ago`
  return `${String(Math.floor(hours / 24))}d ago`
}

/** The editor's fields as text, as the form holds them; `''` is a select's default. */
const Draft = Schema.Struct({
  handle: Schema.String,
  name: Schema.String,
  glyph: AgentGlyph,
  tone: Schema.NullOr(Schema.Number),
  description: Schema.String,
  instructions: Schema.String,
  model: Schema.String,
  reasoningEffort: Schema.String,
  preset: Schema.String,
  enabled: Schema.Boolean,
})
type Draft = typeof Draft.Type

const emptyDraft: Draft = {
  handle: '',
  name: '',
  glyph: '',
  tone: null,
  description: '',
  instructions: '',
  model: '',
  reasoningEffort: '',
  preset: '',
  enabled: true,
}

/** The glyph picker's choices: the name's first letter, then every icon. */
const glyphChoices: ReadonlyArray<AgentGlyph> = ['', ...agentGlyphNames]

/** A stored glyph the directory draws; anything else (a hand-edited file) falls back to the name's first letter. */
const glyphOf = (glyph: string | undefined): AgentGlyph => agentGlyphNames.find(name => name === glyph) ?? ''

/** What the loop answers for an agent, as the form's fields. A model the agent does not pin is the harness default. */
export const draftOf = (agent: AgentInfo): Draft => ({
  handle: agent.id,
  name: agent.name ?? agent.id,
  glyph: glyphOf(agent.glyph),
  tone: agent.tone ?? null,
  description: agent.description,
  instructions: agent.instructions ?? '',
  model: agent.modelPinned === true ? (agent.model ?? '') : '',
  reasoningEffort: agent.reasoningEffort ?? '',
  preset: agent.preset ?? '',
  enabled: agent.enabled ?? true,
})

const effortOf = (value: string): (typeof efforts)[number] | null => efforts.find(effort => effort === value) ?? null

/** The form as the `agents.save` input: `''` is `null` (follow the default), and a new handle comes from the name when left empty. */
const saveInputOf = (draft: Draft, creating: boolean): AgentDraft => ({
  handle: creating && draft.handle.trim() === '' ? handleFrom(draft.name) : draft.handle.trim(),
  name: draft.name.trim(),
  glyph: draft.glyph,
  tone: draft.tone,
  description: draft.description.trim(),
  instructions: draft.instructions,
  model: draft.model === '' ? null : draft.model,
  reasoningEffort: effortOf(draft.reasoningEffort),
  preset: draft.preset === '' ? null : draft.preset,
  enabled: draft.enabled,
})

/** Why the form cannot be saved yet, field by field; empty when it can. */
interface FormProblems {
  name?: string
  handle?: string
}

const problemsOf = (draft: Draft, creating: boolean): FormProblems => {
  const problems: FormProblems = {}
  if (draft.name.trim() === '') problems.name = 'Name the agent: it is what lists and the @ menu show.'
  if (!/^[a-z][a-z0-9-]{0,31}$/u.test(saveInputOf(draft, creating).handle))
    problems.handle = 'A handle starts with a letter and holds a–z, 0–9 and dashes, 32 at most.'
  return problems
}

const Usage = Schema.Struct({ total: Schema.Number, lastUsedAt: Schema.NullOr(Schema.Number), threads: Schema.Array(AgentThread) })
const Preset = Schema.Struct({ id: Schema.String, name: Schema.String })
const Tab = Schema.Literals(['settings', 'threads', 'events'])
type Tab = typeof Tab.Type

export const AgentsMessage = UiSchema.TaggedEnum({
  Loaded: { agents: Schema.Array(AgentInfo), models: Schema.Array(Schema.String), presets: Schema.Array(Preset), now: Schema.Number },
  LoadFailed: { message: Schema.String },
  ClickedRetry: {},
  ClickedAgent: { handle: Schema.String },
  ClickedNew: {},
  ClickedBack: {},
  DiscardConfirmed: { handle: Schema.String, creating: Schema.Boolean },
  KeptEditing: {},
  TypedName: { value: Schema.String },
  TypedHandle: { value: Schema.String },
  PickedGlyph: { glyph: AgentGlyph },
  PickedTone: { tone: Schema.NullOr(Schema.Number) },
  TypedDescription: { value: Schema.String },
  TypedInstructions: { value: Schema.String },
  PickedModel: { value: Schema.String },
  PickedEffort: { value: Schema.String },
  PickedPreset: { value: Schema.String },
  ClickedSave: {},
  ClickedDiscard: {},
  Saved: { handle: Schema.String, created: Schema.Boolean },
  ToggledEnabled: { handle: Schema.String, enabled: Schema.Boolean },
  EnabledSet: { handle: Schema.String, enabled: Schema.Boolean },
  ClickedTab: { tab: Tab },
  UsageLoaded: { handle: Schema.String, usage: Usage },
  EventsLoaded: { handle: Schema.String, events: Schema.Array(AgentEvent) },
  ClickedStart: { handle: Schema.String },
  ClickedThread: { threadId: Schema.String },
  ToggledMenu: { menu: Schema.String, open: Schema.Boolean },
  PickedMenu: { handle: Schema.String, action: Schema.String },
  RemoveConfirmed: { handle: Schema.String },
  CancelledRemove: {},
  Removed: { handle: Schema.String },
  Failed: { message: Schema.String },
})
type AgentsMessage = typeof AgentsMessage.Type

/** The agents, the model catalog and the presets in one read; a catalog or presets read that fails leaves its list empty. */
export class LoadDirectory extends Command.Service<LoadDirectory>()('agents-panel/LoadDirectory', { args: {}, success: AgentsMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.all(
          [
            client.invoke(agentsList, {}),
            client.invoke(modelsList, {}).pipe(
              Effect.map(models => models.map(model => model.id)),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
            client.invoke(agentPresetsList, {}).pipe(
              Effect.map(list => list.presets.map(preset => ({ id: preset.id, name: preset.name }))),
              Effect.orElseSucceed((): ReadonlyArray<typeof Preset.Type> => []),
            ),
            Clock.currentTimeMillis,
          ],
          { concurrency: 'unbounded' },
        ).pipe(
          Effect.match({
            onSuccess: ([agents, models, presets, now]) => AgentsMessage.Loaded({ agents, models, presets, now }),
            onFailure: error => AgentsMessage.LoadFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The form as `agents.save` takes it: a new agent with `create: true`, so a handle someone took meanwhile is refused. */
export class SaveAgent extends Command.Service<SaveAgent>()('agents-panel/SaveAgent', {
  args: { draft: Draft, creating: Schema.Boolean },
  success: AgentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ draft, creating }) => {
        const agent = saveInputOf(draft, creating)
        return client.invoke(agentsSave, creating ? { agent, create: true } : { agent }).pipe(
          Effect.match({
            onSuccess: saved => AgentsMessage.Saved({ handle: saved.handle, created: saved.created }),
            onFailure: error => AgentsMessage.Failed({ message: `${describeError(error)} Your edits are still here: save again.` }),
          }),
        )
      }
    }),
  )
}

export class SetEnabled extends Command.Service<SetEnabled>()('agents-panel/SetEnabled', {
  args: { handle: Schema.String, enabled: Schema.Boolean },
  success: AgentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ handle, enabled }) =>
        client.invoke(agentsEnable, { handle, enabled }).pipe(
          Effect.match({
            onSuccess: set => AgentsMessage.EnabledSet({ handle: set.handle, enabled: set.enabled }),
            onFailure: error => AgentsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The selected agent's threads: the header's count and last use, and the Threads tab. */
export class LoadUsage extends Command.Service<LoadUsage>()('agents-panel/LoadUsage', {
  args: { handle: Schema.String },
  success: AgentsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ handle }) =>
        client.invoke(agentsThreads, { handle }).pipe(
          Effect.match({
            onSuccess: usage => AgentsMessage.UsageLoaded({ handle, usage: { total: usage.total, lastUsedAt: usage.lastUsedAt, threads: usage.threads } }),
            onFailure: error => AgentsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

export class LoadEvents extends Command.Service<LoadEvents>()('agents-panel/LoadEvents', {
  args: { handle: Schema.String },
  success: AgentsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ handle }) =>
        client.invoke(agentsEvents, { handle }).pipe(
          Effect.match({
            onSuccess: read => AgentsMessage.EventsLoaded({ handle, events: read.events }),
            onFailure: error => AgentsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** Removing asks a person first, in the page dialog, naming what goes and what stays. */
export class AskRemove extends Command.Service<AskRemove>()('agents-panel/AskRemove', {
  args: { handle: Schema.String, threads: Schema.Number },
  success: AgentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ handle, threads }) =>
        askPerson<AgentsMessage>(dialogs, {
          plugin: 'agents',
          title: `Remove @${handle}?`,
          body: `Its settings and its list of ${plural(threads, 'thread')} are deleted. The threads themselves stay, and mentions of @${handle} stop reaching it.`,
          confirmLabel: 'Remove agent',
          tone: 'danger',
          yes: AgentsMessage.RemoveConfirmed({ handle }),
          no: AgentsMessage.CancelledRemove(),
          busy: message => AgentsMessage.Failed({ message }),
        })
    }),
  )
}

/** Leaving an editor with unsaved edits asks first (DSH's `confirmLeave`), so a stray click never drops a brief. */
export class AskDiscard extends Command.Service<AskDiscard>()('agents-panel/AskDiscard', {
  args: { current: Schema.String, handle: Schema.String, creating: Schema.Boolean },
  success: AgentsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ current, handle, creating }) =>
        askPerson<AgentsMessage>(dialogs, {
          plugin: 'agents',
          title: 'Discard unsaved changes?',
          body: `${current === '' ? 'This new agent was not saved.' : `Your edits to @${current} were not saved.`} Keep editing to save them first.`,
          confirmLabel: 'Discard',
          tone: 'danger',
          yes: AgentsMessage.DiscardConfirmed({ handle, creating }),
          no: AgentsMessage.KeptEditing(),
          busy: message => AgentsMessage.Failed({ message }),
        })
    }),
  )
}

export class RemoveAgent extends Command.Service<RemoveAgent>()('agents-panel/RemoveAgent', { args: { handle: Schema.String }, success: AgentsMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ handle }) =>
        client.invoke(agentsRemove, { handle, confirm: true }).pipe(
          Effect.match({
            onSuccess: removed => AgentsMessage.Removed({ handle: removed.handle }),
            onFailure: error => AgentsMessage.Failed({ message: `${describeError(error)} Try Remove again.` }),
          }),
        )
    }),
  )
}

const AgentsModel = Schema.Struct({
  agents: Schema.Array(AgentInfo),
  /** `false` until the first read answered: the list says "reading", not "no agents". */
  loaded: Schema.Boolean,
  loadError: Schema.String,
  models: Schema.Array(Schema.String),
  presets: Schema.Array(Preset),
  now: Schema.Number,
  /** The agent the editor shows; `''` with `creating` false is the welcome. */
  selected: Schema.String,
  creating: Schema.Boolean,
  draft: Draft,
  /** The draft as last read or saved: the form is dirty when it differs. */
  base: Draft,
  tab: Tab,
  usage: Schema.NullOr(Usage),
  events: Schema.NullOr(Schema.Array(AgentEvent)),
  /** The open menu: a handle for its row menu, `header` for the editor's. */
  menu: Schema.String,
  /** A save was refused by the form: every problem shows under its field. */
  revealed: Schema.Boolean,
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
})
type AgentsModel = typeof AgentsModel.Type

const AgentsDef = Html.component({ name: 'Agents', model: AgentsModel, message: AgentsMessage, events: IslandEvents })

const isDirty = (model: AgentsModel): boolean => model.creating || JSON.stringify(model.draft) !== JSON.stringify(model.base)

const agentOf = (model: AgentsModel, handle: string): AgentInfo | undefined => model.agents.find(agent => agent.id === handle)

/** One step of the editor: show `handle` (or a new draft), or ask first when edits would be lost. */
const openEditor = (model: AgentsModel, target: { readonly handle: string; readonly creating: boolean; readonly draft?: Draft }): AgentsModel => {
  const agent = agentOf(model, target.handle)
  const draft = target.draft ?? (agent === undefined ? emptyDraft : draftOf(agent))
  return {
    ...model,
    selected: target.creating ? '' : target.handle,
    creating: target.creating,
    draft,
    base: draft,
    tab: 'settings',
    usage: null,
    events: null,
    menu: '',
    revealed: false,
    notice: '',
    error: '',
  }
}

/** A row's second line: the model and effort it runs, its description, or that mentions ignore it. */
const rowLine = (agent: AgentInfo): string =>
  agent.enabled === false
    ? 'Off · mentions ignore it'
    : [agent.model ?? 'no model', agent.reasoningEffort ?? '', agent.description].filter(part => part !== '').join(' · ')

const styles = {
  root: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    boxSizing: 'border-box',
    height: '100%',
    minHeight: 0,
    padding: 3,
    color: 'fg',
    fontFamily: 'sans',
    phone: { padding: 1.5 },
  }),
  pageHead: css.class({ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 2, flexWrap: 'wrap' }),
  titleRow: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, margin: 0 }),
  title: css.class({ margin: 0, fontSize: 'xl', fontWeight: 'semibold', lineHeight: 'snug' }),
  count: css.class({ color: 'fg-muted', fontSize: 'sm', fontVariantNumeric: 'tabular-nums' }),
  subtitle: css.class({ margin: 0, marginTop: 0.5, maxWidth: '520px', color: 'fg-muted', fontSize: 'sm', lineHeight: 'tight' }),
  body: css.class({
    display: 'grid',
    gridTemplateColumns: '288px minmax(0, 1fr)',
    gap: 2,
    flex: '1',
    minHeight: 0,
    phone: { gridTemplateColumns: 'minmax(0, 1fr)' },
  }),
  listPane: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    phone: { '[data-agents-view="detail"] &': { display: 'none' } },
  }),
  list: css.class({
    margin: 0,
    padding: 0,
    listStyle: 'none',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    overflow: 'hidden',
  }),
  row: css.class({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 1.25,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    '&:last-child': { borderBottomWidth: 0 },
    _hover: { backgroundColor: 'bg-hover' },
    '&[data-selected="true"]': { backgroundColor: 'bg-active' },
  }),
  rowMain: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 0.25,
    flex: '1',
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
  }),
  rowHead: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, fontSize: 'md' }),
  rowName: css.class({
    minWidth: 0,
    fontWeight: 'medium',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    '[data-enabled="false"] &': { color: 'fg-muted' },
  }),
  handle: css.class({ flex: 'none', color: 'fg-muted', fontFamily: 'mono', fontSize: 'xs' }),
  rowLine: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  tile: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: '20px',
    height: '20px',
    paddingInline: 0.25,
    boxSizing: 'border-box',
    borderRadius: 'xs',
    fontSize: 'xs',
    fontWeight: 'semibold',
    lineHeight: 'none',
    whiteSpace: 'nowrap',
    userSelect: 'none',
  }),
  tileLarge: css.class({ minWidth: '28px', height: '28px', borderRadius: 'md', fontSize: 'base' }),
  mark: css.class({ width: '14px', height: '14px' }),
  markLarge: css.class({ width: '18px', height: '18px' }),
  switchTarget: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    gap: 0.75,
    minHeight: '28px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
  }),
  track: css.class({
    position: 'relative',
    flex: 'none',
    width: '32px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '14px',
      height: '14px',
      borderRadius: 'round',
      backgroundColor: 'bg-raised',
      boxShadow: 'control',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
      transitionTimingFunction: 'out',
    },
    '[aria-checked="true"] > &': { backgroundColor: 'control-on', '&::after': { transform: 'translateX(14px)' } },
  }),
  more: css.class({
    display: 'inline-flex',
    flex: 'none',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    phone: { width: '44px', height: '44px' },
    touch: { width: '44px', height: '44px' },
  }),
  detail: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    phone: { '[data-agents-view="list"] &': { display: 'none' } },
  }),
  back: css.class({ display: 'none', alignSelf: 'flex-start', phone: { display: 'inline-flex' } }),
  editorHead: css.class({ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  editorTitle: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5, minWidth: 0 }),
  editorName: css.class({ display: 'flex', alignItems: 'center', gap: 1, margin: 0, fontSize: 'md', fontWeight: 'semibold' }),
  facts: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  headActions: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }),
  tabs: css.class({
    display: 'inline-flex',
    alignSelf: 'flex-start',
    gap: 0.25,
    padding: 0.25,
    borderRadius: 'md',
    backgroundColor: 'bg-muted',
  }),
  tab: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '28px',
    paddingInline: 1.25,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    '&[aria-selected="true"]': { backgroundColor: 'bg-raised', color: 'fg', boxShadow: 'control' },
    phone: { minHeight: '44px' },
  }),
  tabCount: css.class({ color: 'fg-muted', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
  section: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    paddingBlock: 2.5,
    borderTopWidth: '1px',
    borderTopStyle: 'solid',
    borderTopColor: 'border',
    '&:first-child': { borderTopWidth: 0, paddingTop: 1 },
  }),
  sectionHead: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, flexWrap: 'wrap', margin: 0 }),
  sectionTitle: css.class({ margin: 0, fontSize: 'sm', fontWeight: 'semibold' }),
  sectionText: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs' }),
  pair: css.class({ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 2, phone: { gridTemplateColumns: 'minmax(0, 1fr)' } }),
  runtimePair: css.class({ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: 2, phone: { gridTemplateColumns: 'minmax(0, 1fr)' } }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75, minWidth: 0 }),
  labelRow: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1, fontSize: 'sm', fontWeight: 'medium' }),
  aside: css.class({ color: 'fg-muted', fontSize: 'xs', fontWeight: 'normal', fontVariantNumeric: 'tabular-nums' }),
  input: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '32px',
    paddingBlock: 0.75,
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'field-edge',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    '&[readonly]': { backgroundColor: 'bg-muted', color: 'fg-muted', borderColor: 'border' },
    '&[aria-invalid="true"]': { borderColor: 'danger' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  mono: css.class({ fontFamily: 'mono' }),
  glyphRow: css.class({ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }),
  glyphChoice: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '32px',
    height: '32px',
    padding: 0,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'md',
    backgroundColor: 'transparent',
    fontSize: 'base',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-checked="true"]': { backgroundColor: 'bg-active', borderColor: 'selected-edge' },
    phone: { width: '44px', height: '44px' },
  }),
  swatches: css.class({ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }),
  swatch: css.class({
    width: '20px',
    height: '20px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'round',
    cursor: 'pointer',
    outlineOffset: '2px',
    '&[aria-checked="true"]': { outlineWidth: '2px', outlineStyle: 'dashed', outlineColor: 'fg' },
    phone: { width: '32px', height: '32px', margin: 0.75 },
  }),
  help: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', lineHeight: 'tight' }),
  textarea: css.class({
    boxSizing: 'border-box',
    width: '100%',
    minHeight: '256px',
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'field-edge',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'sm',
    lineHeight: 'base',
    resize: 'vertical',
    phone: { minHeight: '192px', fontSize: 'base' },
  }),
  saveBar: css.class({
    position: 'sticky',
    bottom: 0,
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
  }),
  saveText: css.class({ flex: '1', minWidth: 0, color: 'fg-muted', fontSize: 'xs' }),
  empty: css.class({
    margin: 0,
    paddingBlock: 3,
    paddingInline: 2,
    borderWidth: '1px',
    borderStyle: 'dashed',
    borderColor: 'border',
    borderRadius: 'lg',
    color: 'fg-muted',
    fontSize: 'sm',
    textAlign: 'center',
  }),
  itemRow: css.class({
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 1,
    width: '100%',
    paddingBlock: 1,
    paddingInline: 1.25,
    borderWidth: 0,
    borderBottomWidth: '1px',
    borderBottomStyle: 'solid',
    borderBottomColor: 'border',
    '&:last-child': { borderBottomWidth: 0 },
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    phone: { minHeight: '44px' },
  }),
  eventKind: css.class({ fontWeight: 'medium' }),
  notice: css.class({
    margin: 0,
    paddingBlock: 0.75,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    fontSize: 'xs',
  }),
}

/** The six identity tiles: the slot's colour drawing the glyph on its tint, as DSH's `AgentGlyph`; the theme sets both. */
const toneTiles = [
  css.class({ backgroundColor: 'agent-1-subtle', color: 'agent-1' }),
  css.class({ backgroundColor: 'agent-2-subtle', color: 'agent-2' }),
  css.class({ backgroundColor: 'agent-3-subtle', color: 'agent-3' }),
  css.class({ backgroundColor: 'agent-4-subtle', color: 'agent-4' }),
  css.class({ backgroundColor: 'agent-5-subtle', color: 'agent-5' }),
  css.class({ backgroundColor: 'agent-6-subtle', color: 'agent-6' }),
]

/** The six swatches, solid. */
const toneSwatches = [
  css.class({ backgroundColor: 'agent-1' }),
  css.class({ backgroundColor: 'agent-2' }),
  css.class({ backgroundColor: 'agent-3' }),
  css.class({ backgroundColor: 'agent-4' }),
  css.class({ backgroundColor: 'agent-5' }),
  css.class({ backgroundColor: 'agent-6' }),
]

const toneNames = ['Azure', 'Olive', 'Copper', 'Violet', 'Magenta', 'Teal']

/** An agent's glyph on its colour tile; decoration, so the name beside it is the label. */
const glyphTile = AgentsDef.fragment((h, glyph: AgentGlyph, name: string, slot: number, large: boolean) =>
  h.span
    .attr('aria-hidden', 'true')
    .attr('data-agent-glyph', glyph === '' ? 'letter' : glyph)
    .attr('data-agent-tone', String(slot))
    .class(classes(styles.tile, large && styles.tileLarge, toneTiles[slot] ?? toneTiles[0] ?? ''))
    .children(glyph === '' ? name.slice(0, 1).toUpperCase() : h.span.class(classes(glyphMasks[glyph], large ? styles.markLarge : styles.mark))),
)

/** A control's outlined icon, decoration beside its words. */
const chromeIcon = AgentsDef.fragment((h, name: keyof typeof chromeMasks) => h.span.attr('aria-hidden', 'true').class(chromeMasks[name]))

const switchControl = AgentsDef.fragment((h, handle: string, enabled: boolean, label: string, word: boolean) =>
  h.button
    .attr('type', 'button')
    .attr('role', 'switch')
    .attr('aria-checked', String(enabled))
    .attr('aria-label', label)
    .attr('data-agent-enable', handle)
    .class(styles.switchTarget)
    .on('click', AgentsMessage.ToggledEnabled({ handle, enabled: !enabled }))
    .children(h.span.class(styles.track).attr('aria-hidden', 'true'), word ? (enabled ? 'On' : 'Off') : []),
)

type MenuParts = Component.Headless.Parts<typeof Menu>

/** An agent's menu: Start thread, Turn on/off (the header's), Duplicate, Remove. The built-in cannot be removed. */
const agentMenu = AgentsDef.fragment((h, model: AgentsModel, agent: AgentInfo, menuId: string, header: boolean) => {
  const builtIn = agent.id === builtInHandle
  const items = [
    ...(header ? [{ value: 'toggle', label: agent.enabled === false ? 'Turn on' : 'Turn off' }] : [{ value: 'start', label: 'Start thread…' }]),
    { value: 'duplicate', label: 'Duplicate' },
    { value: 'remove', label: builtIn ? 'Built in, cannot be removed' : 'Remove…', disabled: builtIn },
  ]
  return Menu(h, {
    key: `agent-menu-${menuId}`,
    props: { open: model.menu === menuId, id: `agent-menu-${menuId}`, items, side: 'bottom', align: 'end' },
    onEmit: {
      Picked: ({ value }) => AgentsMessage.PickedMenu({ handle: agent.id, action: value }),
      Highlighted: () => undefined,
      RequestedQuery: () => undefined,
      Settled: () => undefined,
      RequestedOpen: () => AgentsMessage.ToggledMenu({ menu: menuId, open: true }),
      RequestedClose: () => AgentsMessage.ToggledMenu({ menu: menuId, open: false }),
    },
    view: (menu: MenuParts) =>
      h.span.children(
        menu
          .trigger({ element: h.button })
          .attr('type', 'button')
          .attr('aria-label', header ? 'More actions' : `Actions for ${agent.name ?? agent.id}`)
          .attr('data-agent-menu', menuId)
          .class(styles.more)
          .children(chromeIcon(h, 'dots')),
        menu
          .positioner(h.div.class(headerChip.positioner))
          .children(
            menu
              .popup(h.div.class(headerChip.popup))
              .children(
                ...items.map((item, index) => [
                  ...(item.value === 'remove' && index > 0 ? [h.div.class(headerChip.separator)] : []),
                  menu.item({ element: h.div, value: item.value }).class(headerChip.entry).attr('data-agent-menu-action', item.value).children(item.label),
                ]),
              ),
          ),
      ),
  })
})

const listRow = AgentsDef.fragment((h, model: AgentsModel, agent: AgentInfo) => {
  const name = agent.name ?? agent.id
  const enabled = agent.enabled !== false
  return h.li
    .key(agent.id)
    .attr('data-agent-row', agent.id)
    .attr('data-selected', String(model.selected === agent.id))
    .attr('data-enabled', String(enabled))
    .class(styles.row)
    .children(
      h.button
        .attr('type', 'button')
        .attr('aria-current', model.selected === agent.id ? 'true' : 'false')
        .class(styles.rowMain)
        .on('click', AgentsMessage.ClickedAgent({ handle: agent.id }))
        .children(
          h.span
            .class(styles.rowHead)
            .children(
              glyphTile(h, glyphOf(agent.glyph), name, toneOf({ handle: agent.id, tone: agent.tone ?? null }), false),
              h.span.class(styles.rowName).children(name),
              h.span.class(styles.handle).children(`@${agent.id}`),
            ),
          h.span.attr('data-agent-line', agent.id).class(classes(styles.rowLine, truncate)).children(rowLine(agent)),
        ),
      switchControl(h, agent.id, enabled, `${enabled ? 'Turn off' : 'Turn on'} @${agent.id}`, false),
      agentMenu(h, model, agent, agent.id, false),
    )
})

const labelRow = AgentsDef.fragment((h, forId: string, label: string, aside: string) =>
  h.div
    .class(styles.labelRow)
    .children(h.label.attr('for', forId).children(label), aside === '' ? [] : h.span.attr('data-agent-counter', forId).class(styles.aside).children(aside)),
)

const problemLine = AgentsDef.fragment((h, field: string, problem: string | undefined, revealed: boolean, hint: string) =>
  problem !== undefined && revealed
    ? h.p.attr('id', `agent-${field}-problem`).attr('data-agent-problem', field).attr('role', 'alert').class(inlineError).children(problem)
    : hint === ''
      ? []
      : h.p.attr('id', `agent-${field}-hint`).class(styles.help).children(hint),
)

const sectionHead = AgentsDef.fragment((h, title: string, text: string) =>
  h.div.class(styles.sectionHead).children(h.h3.class(styles.sectionTitle).children(title), h.p.class(styles.sectionText).children(text)),
)

/** Identity: name and handle side by side, the glyph, the colour and the description. */
const identitySection = AgentsDef.fragment((h, model: AgentsModel) => {
  const draft = model.draft
  const problems = problemsOf(draft, model.creating)
  const locked = !model.creating
  const handleInput = h.input
    .attr('id', 'agent-handle')
    .attr('data-agent-field', 'handle')
    .attr('maxlength', '32')
    .attr('autocomplete', 'off')
    .attr('autocapitalize', 'none')
    .attr('spellcheck', 'false')
    .attr('placeholder', handleFrom(draft.name === '' ? 'agent' : draft.name))
    .attr('aria-invalid', String(problems.handle !== undefined && model.revealed))
    .class(classes(styles.input, styles.mono))
    .value(locked ? `@ ${draft.handle}` : draft.handle)
    .on('input', ({ value }) => AgentsMessage.TypedHandle({ value }))
  const slot = toneOf({ handle: saveInputOf(draft, model.creating).handle, tone: draft.tone })
  return h.section
    .attr('data-agent-section', 'identity')
    .class(styles.section)
    .children(
      sectionHead(h, 'Identity', 'How the agent shows up in lists, the @ menu and mention cards.'),
      h.div.class(styles.pair).children(
        h.div.class(styles.field).children(
          labelRow(h, 'agent-name', 'Name', counter(draft.name.length, agentLimits.name)),
          h.input
            .attr('id', 'agent-name')
            .attr('data-agent-field', 'name')
            .attr('maxlength', String(agentLimits.name))
            .attr('autocomplete', 'off')
            .attr('placeholder', 'e.g. Code reviewer')
            .attr('aria-invalid', String(problems.name !== undefined && model.revealed))
            .class(styles.input)
            .value(draft.name)
            .on('input', ({ value }) => AgentsMessage.TypedName({ value })),
          problemLine(h, 'name', problems.name, model.revealed, ''),
        ),
        h.div
          .class(styles.field)
          .children(
            h.div
              .class(styles.labelRow)
              .children(
                h.label.attr('for', 'agent-handle').children('Handle'),
                locked ? h.span.attr('data-tip', 'Locked').attr('data-agent-locked', '').class(styles.aside).children(chromeIcon(h, 'lock')) : [],
              ),
            locked ? handleInput.attr('readonly', '').attr('aria-describedby', 'agent-handle-hint') : handleInput,
            problemLine(
              h,
              'handle',
              problems.handle,
              model.revealed,
              locked
                ? 'The handle is the identity mentions point at, so it stays fixed.'
                : `Mention it as @${saveInputOf(draft, true).handle}. It cannot change after saving.`,
            ),
          ),
      ),
      h.div.class(styles.field).children(
        h.div.class(styles.labelRow).children(h.span.attr('id', 'agent-glyph-label').children('Glyph')),
        h.div
          .attr('role', 'radiogroup')
          .attr('aria-labelledby', 'agent-glyph-label')
          .class(styles.glyphRow)
          .children(
            ...glyphChoices.map(glyph =>
              h.button
                .key(`glyph-${glyph}`)
                .attr('type', 'button')
                .attr('role', 'radio')
                .attr('aria-checked', String(draft.glyph === glyph))
                .attr('aria-label', glyph === '' ? 'First letter' : glyph)
                .attr('data-tip', glyph === '' ? 'First letter' : glyph)
                .attr('data-agent-glyph-choice', glyph === '' ? 'letter' : glyph)
                .class(styles.glyphChoice)
                .on('click', AgentsMessage.PickedGlyph({ glyph }))
                .children(glyphTile(h, glyph, draft.name === '' ? 'A' : draft.name, slot, false)),
            ),
          ),
      ),
      h.div.class(styles.field).children(
        h.div.class(styles.labelRow).children(h.span.children('Colour')),
        h.div
          .attr('role', 'radiogroup')
          .attr('aria-label', 'Colour')
          .class(styles.swatches)
          .children(
            ...toneSwatches.map((swatch, index) =>
              h.button
                .key(`tone-${String(index)}`)
                .attr('type', 'button')
                .attr('role', 'radio')
                .attr('aria-checked', String(slot === index))
                .attr('aria-label', `${toneNames[index] ?? ''}${draft.tone === null && slot === index ? ' (default)' : ''}`)
                .attr('data-agent-tone', String(index))
                .attr('data-tip', toneNames[index] ?? '')
                .class(classes(styles.swatch, swatch))
                .on('click', AgentsMessage.PickedTone({ tone: index })),
            ),
            draft.tone === null
              ? []
              : Button(h, { props: { type: 'button' }, onPress: AgentsMessage.PickedTone({ tone: null }) })
                  .attr('data-agent-tone-default', '')
                  .class(buttonClasses.ghostSm)
                  .children('Use default'),
          ),
        h.p.class(styles.help).children('Marks its tile and mentions. The theme sets the colours, so a new theme recolours the agent.'),
      ),
      h.div.class(styles.field).children(
        labelRow(h, 'agent-description', 'Description', counter(draft.description.length, agentLimits.description)),
        h.input
          .attr('id', 'agent-description')
          .attr('data-agent-field', 'description')
          .attr('maxlength', String(agentLimits.description))
          .attr('placeholder', 'One line: what you would ask it for')
          .class(styles.input)
          .value(draft.description)
          .on('input', ({ value }) => AgentsMessage.TypedDescription({ value })),
      ),
    )
})

const instructionsSection = AgentsDef.fragment((h, model: AgentsModel) =>
  h.section
    .attr('data-agent-section', 'instructions')
    .class(styles.section)
    .children(
      sectionHead(h, 'Instructions', "The agent's standing brief. It opens every thread the agent starts, before your task."),
      h.div.class(styles.field).children(
        labelRow(h, 'agent-instructions', 'Instructions', counter(model.draft.instructions.length, agentLimits.instructions)),
        h.textarea
          .attr('id', 'agent-instructions')
          .attr('data-agent-field', 'instructions')
          .attr('maxlength', String(agentLimits.instructions))
          .attr('placeholder', 'Role: what this agent is for.\nConstraints: what it must and must not do.\nOutput: the shape of a good answer.')
          .class(styles.textarea)
          .value(model.draft.instructions)
          .on('input', ({ value }) => AgentsMessage.TypedInstructions({ value })),
        h.p.class(styles.help).children('Plain text or Markdown. Agent edits apply to new threads only.'),
      ),
    ),
)

const runtimeSection = AgentsDef.fragment((h, model: AgentsModel) => {
  const draft = model.draft
  const modelOptions = [
    { value: '', label: 'Harness default' },
    ...model.models.map(id => ({ value: id, label: id })),
    ...(draft.model === '' || model.models.includes(draft.model) ? [] : [{ value: draft.model, label: `${draft.model} (not offered here)` }]),
  ]
  const presetOptions = [
    { value: '', label: 'Host default' },
    ...model.presets.map(preset => ({ value: preset.id, label: preset.name })),
    ...(draft.preset === '' || model.presets.some(preset => preset.id === draft.preset) ? [] : [{ value: draft.preset, label: `${draft.preset} (not found)` }]),
  ]
  return h.section
    .attr('data-agent-section', 'runtime')
    .class(styles.section)
    .children(
      sectionHead(h, 'Model and tools', 'What its threads run on. Leave them on default to follow the harness.'),
      h.div.class(styles.runtimePair).children(
        h.div.class(styles.field).children(
          h.div.class(styles.labelRow).children(h.span.children('Model')),
          SelectField(h, {
            key: 'agent-model',
            props: { id: 'agent-model', label: 'Model', value: draft.model, options: modelOptions, wide: true },
            onEmit: ({ value }) => AgentsMessage.PickedModel({ value }),
          }),
        ),
        h.div.class(styles.field).children(
          h.div.class(styles.labelRow).children(h.span.children('Reasoning')),
          SelectField(h, {
            key: 'agent-effort',
            props: {
              id: 'agent-effort',
              label: 'Reasoning',
              value: draft.reasoningEffort,
              options: [{ value: '', label: 'Model default' }, ...efforts.map(effort => ({ value: effort, label: effort }))],
              wide: true,
            },
            onEmit: ({ value }) => AgentsMessage.PickedEffort({ value }),
          }),
        ),
      ),
      h.div.class(styles.field).children(
        h.div.class(styles.labelRow).children(h.span.children('Tool preset')),
        SelectField(h, {
          key: 'agent-preset',
          props: { id: 'agent-preset', label: 'Tools (preset)', value: draft.preset, options: presetOptions, wide: true },
          onEmit: ({ value }) => AgentsMessage.PickedPreset({ value }),
        }),
        h.p.class(styles.help).children('A preset decides which tools and system prompt a thread starts with.'),
      ),
    )
})

const saveBar = AgentsDef.fragment((h, model: AgentsModel) => {
  const handle = saveInputOf(model.draft, model.creating).handle
  const count = Object.keys(problemsOf(model.draft, model.creating)).length
  const text =
    count > 0 && model.revealed
      ? count === 1
        ? 'Fix 1 field to save'
        : `Fix ${String(count)} fields to save`
      : model.creating
        ? `Creates @${handle}`
        : 'Unsaved changes'
  return h.div
    .attr('role', 'region')
    .attr('aria-label', 'Save changes')
    .attr('data-agent-save-bar', '')
    .class(styles.saveBar)
    .children(
      h.span.class(classes(styles.saveText, truncate)).children(text),
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AgentsMessage.ClickedDiscard() })
        .attr('data-agent-action', 'discard')
        .class(buttonClasses.ghostSm)
        .children(model.creating ? 'Cancel' : 'Discard'),
      Button(h, { props: { type: 'button', disabled: model.busy }, onPress: AgentsMessage.ClickedSave() })
        .attr('data-agent-action', 'save')
        .attr('aria-busy', String(model.busy))
        .class(buttonClasses.primarySm)
        .children(model.creating ? 'Create agent' : 'Save'),
    )
})

const threadsView = AgentsDef.fragment((h, model: AgentsModel, agent: AgentInfo) => {
  if (model.usage === null) return h.p.attr('aria-busy', 'true').class(styles.empty).children('Reading the threads…')
  if (model.usage.threads.length === 0)
    return h.div
      .class(styles.empty)
      .attr('data-agent-threads-empty', '')
      .children(
        h.p.children(`No threads yet. Threads @${agent.id} starts are listed here and stay after a restart.`),
        Button(h, { props: { type: 'button' }, onPress: AgentsMessage.ClickedStart({ handle: agent.id }) })
          .class(buttonClasses.secondarySm)
          .children('Start thread'),
      )
  return h.div
    .attr('role', 'list')
    .attr('aria-label', 'Threads started')
    .class(styles.list)
    .children(
      ...model.usage.threads.map(thread =>
        h.button
          .key(thread.threadId)
          .attr('type', 'button')
          .attr('role', 'listitem')
          .attr('data-agent-thread', thread.threadId)
          .class(styles.itemRow)
          .on('click', AgentsMessage.ClickedThread({ threadId: thread.threadId }))
          .children(
            h.span.class(truncate).children(thread.title === '' ? 'Untitled thread' : thread.title),
            h.span.class(styles.facts).children(ago(thread.lastRunAt, model.now)),
          ),
      ),
    )
})

const eventWords = {
  created: 'Created',
  edited: 'Edited',
  enabled: 'Turned on',
  disabled: 'Turned off',
  removed: 'Removed',
  thread: 'Started a thread',
} satisfies Record<AgentEvent['kind'], string>

const eventsView = AgentsDef.fragment((h, model: AgentsModel, agent: AgentInfo) => {
  if (model.events === null) return h.p.attr('aria-busy', 'true').class(styles.empty).children('Reading the history…')
  if (model.events.length === 0)
    return h.p
      .attr('data-agent-events-empty', '')
      .class(styles.empty)
      .children(`No history yet: saving @${agent.id}, turning it on or off and its threads are listed here.`)
  return h.ul
    .attr('aria-label', 'Events')
    .class(styles.list)
    .children(
      ...model.events.map(event =>
        h.li
          .key(String(event.id))
          .attr('data-agent-event', event.kind)
          .class(styles.itemRow)
          .children(
            h.span.class(truncate).children(h.span.class(styles.eventKind).children(eventWords[event.kind]), event.detail === '' ? '' : ` · ${event.detail}`),
            h.span.class(styles.facts).children(ago(event.at, model.now)),
          ),
      ),
    )
})

const tabButton = AgentsDef.fragment((h, model: AgentsModel, tab: Tab, label: string, count: number | null) =>
  h.button
    .attr('type', 'button')
    .attr('role', 'tab')
    .attr('aria-selected', String(model.tab === tab))
    .attr('data-agent-tab', tab)
    .class(styles.tab)
    .on('click', AgentsMessage.ClickedTab({ tab }))
    .children(label, count === null ? [] : h.span.class(styles.tabCount).children(String(count))),
)

const editorView = AgentsDef.fragment((h, model: AgentsModel) => {
  const agent = model.creating ? undefined : agentOf(model, model.selected)
  if (!model.creating && agent === undefined)
    return h.p.class(styles.empty).children(`@${model.selected} was removed, perhaps from another window or by an agent tool.`)
  const name = model.creating ? (model.draft.name.trim() === '' ? 'New agent' : model.draft.name) : (agent?.name ?? model.selected)
  const handle = saveInputOf(model.draft, model.creating).handle
  const usage = model.usage
  const facts = model.creating
    ? `@${handle} · not saved yet`
    : `@${model.selected} · ${plural(usage?.total ?? 0, 'thread')}${usage?.lastUsedAt === null || usage?.lastUsedAt === undefined ? '' : ` · used ${ago(usage.lastUsedAt, model.now)}`}`
  return h.div.class(styles.field).children(
    Button(h, { props: { type: 'button' }, onPress: AgentsMessage.ClickedBack() })
      .attr('data-agent-back', '')
      .class(classes(buttonClasses.ghostSm, styles.back))
      .children(chromeIcon(h, 'back'), 'All agents'),
    h.div.class(styles.editorHead).children(
      h.div.class(styles.editorTitle).children(
        h.h2
          .attr('data-agent-title', '')
          .class(styles.editorName)
          .children(glyphTile(h, model.draft.glyph, name, toneOf({ handle, tone: model.draft.tone }), true), h.span.class(truncate).children(name)),
        h.p.attr('data-agent-facts', '').class(styles.facts).children(facts),
      ),
      agent === undefined
        ? []
        : h.div.class(styles.headActions).children(
            switchControl(h, agent.id, agent.enabled !== false, 'Enabled', true),
            Button(h, { props: { type: 'button' }, onPress: AgentsMessage.ClickedStart({ handle: agent.id }) })
              .attr('data-agent-action', 'start')
              .class(buttonClasses.secondarySm)
              .children(chromeIcon(h, 'start'), 'Start thread'),
            agentMenu(h, model, agent, 'header', true),
          ),
    ),
    agent === undefined
      ? []
      : h.div
          .attr('role', 'tablist')
          .attr('aria-label', 'Agent views')
          .class(styles.tabs)
          .children(
            tabButton(h, model, 'settings', 'Settings', null),
            tabButton(h, model, 'threads', 'Threads', usage?.total ?? null),
            tabButton(h, model, 'events', 'Events', null),
          ),
    model.tab === 'settings' || agent === undefined
      ? h.div
          .attr('role', 'tabpanel')
          .attr('data-agent-panel', 'settings')
          .children(identitySection(h, model), instructionsSection(h, model), runtimeSection(h, model), isDirty(model) ? saveBar(h, model) : [])
      : model.tab === 'threads'
        ? h.div
            .attr('role', 'tabpanel')
            .attr('data-agent-panel', 'threads')
            .children(threadsView(h, model, agent))
        : h.div
            .attr('role', 'tabpanel')
            .attr('data-agent-panel', 'events')
            .children(eventsView(h, model, agent)),
  )
})

const welcome = AgentsDef.fragment((h, model: AgentsModel) =>
  h.p
    .attr('data-agents-welcome', '')
    .class(styles.empty)
    .children(
      model.agents.length <= 1
        ? 'Only the built-in @default so far. An agent is a name, a brief and a model: use New agent for work you repeat, then mention its @handle where a thread starts.'
        : 'Pick an agent to edit it, or use New agent to start one.',
    ),
)

const listPane = AgentsDef.fragment((h, model: AgentsModel) => {
  if (model.loadError !== '')
    return h.div
      .attr('role', 'alert')
      .class(styles.empty)
      .children(
        h.p.children(`The agents did not load: ${model.loadError}`),
        Button(h, { props: { type: 'button' }, onPress: AgentsMessage.ClickedRetry() })
          .class(buttonClasses.secondarySm)
          .children('Retry'),
      )
  if (!model.loaded) return h.p.attr('aria-busy', 'true').class(styles.empty).children('Reading the agents…')
  return h.ul
    .attr('aria-label', 'Agents')
    .attr('data-agents-list', '')
    .class(styles.list)
    .children(...model.agents.map(agent => listRow(h, model, agent)))
})

/** The form, one field changed; a new agent's handle follows its name until the person types one. */
const edit = (model: AgentsModel, patch: Partial<Draft>): AgentsModel => ({ ...model, draft: { ...model.draft, ...patch }, notice: '' })

/** Opens `handle` (or a new draft), asking first when the editor holds unsaved edits. */
const navigate = ($: { readonly model: AgentsModel }, target: { readonly handle: string; readonly creating: boolean }) =>
  isDirty($.model) && !(target.creating === false && target.handle === $.model.selected)
    ? { ask: AskDiscard.make({ current: $.model.creating ? '' : $.model.selected, handle: target.handle, creating: target.creating }) }
    : { open: openEditor($.model, target) }

export const AgentsNoDeps = AgentsDef.make({
  init: $ =>
    $.set({
      agents: [],
      loaded: false,
      loadError: '',
      models: [],
      presets: [],
      now: 0,
      selected: '',
      creating: false,
      draft: emptyDraft,
      base: emptyDraft,
      tab: 'settings',
      usage: null,
      events: null,
      menu: '',
      revealed: false,
      busy: false,
      notice: '',
      error: '',
    }).run(LoadDirectory.make({})),
  update: {
    Loaded: ($, { agents, models, presets, now }) => {
      const current = $.model.selected === '' ? undefined : agents.find(agent => agent.id === $.model.selected)
      // A fresh read refreshes a clean editor; one holding edits keeps them.
      const fresh = current !== undefined && !isDirty($.model) ? draftOf(current) : undefined
      const read = $.evolve({
        agents: agents.filter(agent => agent.external !== true),
        models: [...models],
        presets: [...presets],
        now,
        loaded: true,
        loadError: '',
        busy: false,
      })
      return fresh === undefined ? read : read.evolve({ draft: fresh, base: fresh })
    },
    LoadFailed: ($, { message }) => $.evolve({ loadError: message, busy: false }),
    ClickedRetry: $ => $.evolve({ loadError: '' }).run(LoadDirectory.make({})),
    ClickedAgent: ($, { handle }) => {
      const next = navigate($, { handle, creating: false })
      return next.ask === undefined ? $.set(next.open).run(LoadUsage.make({ handle })) : $.run(next.ask)
    },
    ClickedNew: $ => {
      const next = navigate($, { handle: '', creating: true })
      return next.ask === undefined ? $.set(next.open) : $.run(next.ask)
    },
    ClickedBack: $ => $.evolve({ selected: '', creating: false, draft: emptyDraft, base: emptyDraft, menu: '', revealed: false }),
    DiscardConfirmed: ($, { handle, creating }) => {
      const opened = openEditor($.model, { handle, creating })
      return creating || handle === '' ? $.set(opened) : $.set(opened).run(LoadUsage.make({ handle }))
    },
    KeptEditing: $ => $,
    TypedName: ($, { value }) => $.set(edit($.model, { name: value })),
    TypedHandle: ($, { value }) => ($.model.creating ? $.set(edit($.model, { handle: value.toLowerCase() })) : $),
    PickedGlyph: ($, { glyph }) => $.set(edit($.model, { glyph })),
    PickedTone: ($, { tone }) => $.set(edit($.model, { tone })),
    TypedDescription: ($, { value }) => $.set(edit($.model, { description: value })),
    TypedInstructions: ($, { value }) => $.set(edit($.model, { instructions: value })),
    PickedModel: ($, { value }) => $.set(edit($.model, { model: value })),
    PickedEffort: ($, { value }) => $.set(edit($.model, { reasoningEffort: value })),
    PickedPreset: ($, { value }) => $.set(edit($.model, { preset: value })),
    ClickedSave: $ =>
      Object.keys(problemsOf($.model.draft, $.model.creating)).length > 0
        ? $.evolve({ revealed: true })
        : $.evolve({ busy: true, error: '', notice: '' }).run(SaveAgent.make({ draft: $.model.draft, creating: $.model.creating })),
    ClickedDiscard: $ =>
      $.model.creating
        ? $.evolve({ creating: false, draft: emptyDraft, base: emptyDraft, revealed: false })
        : $.evolve({ draft: $.model.base, revealed: false }),
    Saved: ($, { handle, created }) =>
      $.evolve({
        busy: false,
        creating: false,
        selected: handle,
        base: { ...$.model.draft, handle },
        draft: { ...$.model.draft, handle },
        revealed: false,
        notice: created ? `Created @${handle}. Mention it where a thread starts, or start one from here.` : 'Saved. Threads started from now on run with it.',
      })
        .run(LoadDirectory.make({}))
        .run(LoadUsage.make({ handle })),
    ToggledEnabled: ($, { handle, enabled }) => $.evolve({ busy: true, menu: '' }).run(SetEnabled.make({ handle, enabled })),
    EnabledSet: ($, { handle, enabled }) => {
      const set = $.evolve({ busy: false, notice: enabled ? `@${handle} is on.` : `@${handle} is off: mentions ignore it.` })
      const shown = $.model.selected === handle ? set.evolve({ draft: { ...$.model.draft, enabled }, base: { ...$.model.base, enabled } }) : set
      return shown.run(LoadDirectory.make({}))
    },
    ClickedTab: ($, { tab }) => {
      const handle = $.model.selected
      if (handle === '') return $.evolve({ tab })
      if (tab === 'threads') return $.evolve({ tab }).run(LoadUsage.make({ handle }))
      if (tab === 'events') return $.evolve({ tab, events: null }).run(LoadEvents.make({ handle }))
      return $.evolve({ tab })
    },
    UsageLoaded: ($, { handle, usage }) => (handle === $.model.selected ? $.evolve({ usage }) : $),
    EventsLoaded: ($, { handle, events }) => (handle === $.model.selected ? $.evolve({ events: [...events] }) : $),
    ClickedStart: ($, { handle }) => $.evolve({ menu: '' }).emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: '', agent: handle } })),
    ClickedThread: ($, { threadId }) => $.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId } })),
    ToggledMenu: ($, { menu, open }) => $.evolve({ menu: open ? menu : '' }),
    PickedMenu: ($, { handle, action }) => {
      const agent = agentOf($.model, handle)
      const closed = $.evolve({ menu: '' })
      if (agent === undefined) return closed
      if (action === 'start') return closed.emit(IslandEvents.OpenPanel({ kind: 'thread', params: { threadId: '', agent: handle } }))
      if (action === 'toggle') return closed.evolve({ busy: true }).run(SetEnabled.make({ handle, enabled: agent.enabled === false }))
      if (action === 'remove')
        return handle === builtInHandle
          ? closed
          : closed.run(AskRemove.make({ handle, threads: $.model.selected === handle ? ($.model.usage?.total ?? 0) : 0 }))
      if (action === 'duplicate') {
        const source = draftOf(agent)
        const copy = { ...source, handle: `${handle}-copy`.slice(0, 32), name: `${source.name} copy`.slice(0, agentLimits.name) }
        const next = navigate($, { handle: '', creating: true })
        return next.ask === undefined ? closed.set(openEditor($.model, { handle: '', creating: true, draft: copy })) : closed.run(next.ask)
      }
      return closed
    },
    RemoveConfirmed: ($, { handle }) => $.evolve({ busy: true }).run(RemoveAgent.make({ handle })),
    CancelledRemove: $ => $,
    Removed: ($, { handle }) => {
      const removed = $.evolve({ busy: false, notice: `Removed @${handle}. Its threads stay; mentions of @${handle} no longer reach it.` })
      const shown = $.model.selected === handle ? removed.evolve({ selected: '', draft: emptyDraft, base: emptyDraft }) : removed
      return shown.run(LoadDirectory.make({}))
    },
    Failed: ($, { message }) => $.evolve({ busy: false, error: message, notice: '' }),
  },
  view: (h, model) => {
    const detail = model.creating || model.selected !== ''
    return h.section
      .attr('id', 'agents-panel')
      .attr('data-agents-view', detail ? 'detail' : 'list')
      .attr('aria-busy', String(model.busy))
      .class(classes(styles.root, phoneTargets))
      .children(
        h.header.class(styles.pageHead).children(
          h.div.children(
            h.h1
              .class(styles.titleRow)
              .children(
                h.span.class(styles.title).children('Agents'),
                model.loaded ? h.span.attr('data-agents-count', '').class(styles.count).children(String(model.agents.length)) : [],
              ),
            h.p
              .class(styles.subtitle)
              .children('Saved @handles with a brief, a model and tools. Mention one where a thread starts, or start a thread from here.'),
          ),
          Button(h, { props: { type: 'button' }, onPress: AgentsMessage.ClickedNew() })
            .attr('data-agent-action', 'new')
            .class(buttonClasses.primarySm)
            .children(chromeIcon(h, 'plus'), 'New agent'),
        ),
        h.div.class(styles.body).children(
          h.div.attr('role', 'region').attr('aria-label', 'Agent list').class(styles.listPane).children(listPane(h, model)),
          h.div
            .attr('role', 'region')
            .attr('aria-label', 'Agent detail')
            .class(styles.detail)
            .children(
              model.error === ''
                ? []
                : h.p.attr('role', 'alert').attr('data-agents-error', '').class(classes(styles.notice, inlineError)).children(model.error),
              model.notice === '' ? [] : h.p.attr('role', 'status').attr('data-agents-notice', '').class(styles.notice).children(model.notice),
              detail ? editorView(h, model) : welcome(h, model),
            ),
        ),
      )
  },
})

/** The panel on Effect UI: every read and write goes through the page's own connection. */
export const Agents = AgentsNoDeps.pipe(
  Component.provide([
    LoadDirectory.layer,
    SaveAgent.layer,
    SetEnabled.layer,
    LoadUsage.layer,
    LoadEvents.layer,
    RemoveAgent.layer,
    AskRemove.layer.pipe(Layer.provide(PageDialog.layer)),
    AskDiscard.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export default { component: Agents, events: IslandEvents } satisfies IslandModule
