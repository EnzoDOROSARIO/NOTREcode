import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { TextKit } from '@notrecode/runtime-contracts/text'

const Tools = Schema.Union([
  Schema.Literal('inherit'),
  Schema.Struct({
    allow: Schema.optionalKey(Schema.Array(Schema.String)),
    deny: Schema.optionalKey(Schema.Array(Schema.String)),
    rules: Schema.optionalKey(Schema.Array(Schema.Struct({ tool: Schema.String }))),
  }),
])

const Preset = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  instructions: Schema.String,
  model: Schema.optionalKey(Schema.String),
  tools: Schema.optionalKey(Tools),
  approvals: Schema.optionalKey(Schema.String),
  budget: Schema.optionalKey(Schema.Struct({ maxSteps: Schema.optionalKey(Schema.Int) })),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  source: Schema.String,
  file: Schema.NullOr(Schema.String),
  shadows: Schema.Array(Schema.String),
})

/** `agentPresets.list`: every preset with where it came from, and the installation default. */
const PresetList = Schema.Struct({ presets: Schema.Array(Preset), default: Schema.NullOr(Schema.String) })

/** `agentPresets.resolve`: the preset the open thread's next turn runs with, and who chose it. */
const Resolution = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  preset: Schema.NullOr(Schema.Struct({ id: Schema.String })),
  selectedBy: Schema.Literals(['thread', 'default', 'opted-out', 'none']),
})

/** `agentPresets.set`: the choice as written and where it landed. */
const SetOutput = Schema.Struct({
  threadId: Schema.NullOr(Schema.String),
  preset: Schema.String,
  previous: Schema.NullOr(Schema.String),
  scope: Schema.Literals(['thread', 'installation']),
})

const RowKey = Schema.Struct({ preset: Schema.String, thread: Schema.NullOr(Schema.String) })

const presetOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).preset
const threadOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).thread

/** The tools a preset narrows the agent to: `all tools`, `12 tools`, how many it removes and how many call rules refuse. */
const toolsText = (tools: Schema.Schema.Type<typeof Tools> | undefined): string => {
  if (tools === undefined || tools === 'inherit') return 'all tools'
  const allowed = tools.allow?.length
  const denied = tools.deny?.length ?? 0
  const base = allowed === undefined ? 'all tools' : TextKit.plural({ count: allowed, one: 'tool' })
  const narrowed = denied === 0 ? base : `${base} minus ${denied}`
  const rules = tools.rules?.length ?? 0
  return rules === 0 ? narrowed : `${narrowed} · ${TextKit.plural({ count: rules, one: 'call rule' })}`
}

/** The word a marked row adds: who chose the preset the thread's next turn runs. */
const marks = { thread: 'this thread', default: 'the default', 'opted-out': '', none: '' } as const

/** One row per preset, the one the open thread's next turn runs marked, with what it changes. */
const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => {
  const list = ScreenSpecs.decode(PresetList, output)
  const resolved = also === undefined || also === null ? null : ScreenSpecs.decode(Resolution, also)
  const chosen = resolved?.preset?.id ?? null
  const note = resolved === null ? '' : marks[resolved.selectedBy]
  return list.presets.map(preset => {
    const marked = preset.id === chosen
    return {
      key: preset.id,
      label: `${marked ? '●' : '○'} ${preset.id}`,
      detail: [`model ${preset.model ?? 'inherit'}`, `approvals ${preset.approvals ?? 'inherit'}`, toolsText(preset.tools), ...(marked ? [note] : [])]
        .filter(part => part !== '')
        .join(' · '),
      data: { preset: preset.id, thread: resolved?.threadId ?? null },
    }
  })
}

/** What Enter shows: the preset as it resolves, its limits, and the role prompt the agent gets. */
const showText = (output: Schema.Json): string => {
  const entry = ScreenSpecs.decode(Preset, output)
  const limits = [
    `model ${entry.model ?? 'inherit'}`,
    `approvals ${entry.approvals ?? 'inherit'}`,
    toolsText(entry.tools),
    ...(entry.budget?.maxSteps === undefined ? [] : [`steps ${entry.budget.maxSteps}`]),
  ].join(' · ')
  return [
    `${entry.id} · ${entry.name} · ${entry.source}`,
    entry.description,
    limits,
    ...(entry.tags === undefined ? [] : [`tags ${entry.tags.join(', ')}`]),
    ...(entry.file === null ? [] : [`file ${entry.file}`]),
    ...(entry.shadows.length === 0 ? [] : [`shadows ${entry.shadows.join(', ')}`]),
    '',
    entry.instructions,
  ].join('\n')
}

/** What `u` reports: the choice, what it replaced, and when it applies. */
const useText = (output: Schema.Json): string => {
  const result = ScreenSpecs.decode(SetOutput, output)
  const where = result.scope === 'thread' ? 'this thread' : 'the installation default'
  return `${where}: ${result.preset}${result.previous === null ? '' : ` (was ${result.previous})`} · applies from the next turn`
}

/**
 * Agents for a terminal: the presets this installation has — a role prompt, a model, a tool policy and limits that only
 * tighten — with the one the open thread's next turn runs marked. Enter shows one (`agentPresets.show`), `u` uses it for
 * the open thread (`agentPresets.set`, the operation the web thread header's preset picker calls); with no thread open
 * `u` sets the installation default, which is the same operation without a thread. The screen is `/agents` and the
 * palette's "Open Agents" row.
 */
const agentsScreen: ScreenSpec = {
  id: 'agents',
  title: 'Agents',
  slash: 'agents',
  load: { operation: 'agentPresets.list', input: () => ({}) },
  also: { operation: 'agentPresets.resolve', input: context => (context.thread === null ? {} : { threadId: context.thread }) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Show',
      operation: 'agentPresets.show',
      input: row => ({ id: presetOf(row) }),
      confirm: false,
      after: 'result',
      format: showText,
    },
    {
      key: 'u',
      label: 'Use',
      operation: 'agentPresets.set',
      input: row => {
        const thread = threadOf(row)
        return thread === null ? { preset: presetOf(row) } : { threadId: thread, preset: presetOf(row) }
      },
      confirm: false,
      after: 'result',
      format: useText,
    },
  ],
}

export default agentsScreen
