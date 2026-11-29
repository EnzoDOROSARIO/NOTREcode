import { Kernel } from '@maocode/kernel'
import type { OnboardingStep } from '@maocode/runtime'
import { Context, Effect, Option, Schema } from 'effect'
import type { OnboardingStepStatus } from './contracts.ts'

/** The setting a first-run step records the user's choice in: done once a config file sets it, even to the default. */
const chosen = (key: string) => ({ operation: 'config.get', input: { key }, path: 'settings.0.modified', anyOf: [true] })

/** The harness's first step, before every plugin's: nothing in a project loads until it is trusted. */
const harnessLead: ReadonlyArray<OnboardingStep> = [
  {
    id: 'trust',
    title: 'Trust this project',
    hint: 'Trust the project so its .maocode/ config and plugins load; you see what would load first.',
    check: { operation: 'runtime.info', path: 'trust.status', anyOf: ['trusted', null] },
    action: { operation: 'trust.grant', input: { confirm: true }, label: 'Trust project' },
    command: 'mao trust',
  },
]

/** The harness's steps after the plugins' own (accounts adopted first, so the model pick sees them). */
const harnessTail: ReadonlyArray<OnboardingStep> = [
  {
    id: 'model-source',
    title: 'Connect a model',
    hint: 'Adopt a Claude Code or Codex login (mao accounts adopt) or add an API key; until then the offline demo answers.',
    check: { operation: 'models.recommend', path: 'usable', anyOf: [true] },
    action: { operation: 'accounts.adopt', input: {}, label: 'Adopt logins' },
    command: 'mao accounts adopt',
    // Recommended, not required: every channel answers through the offline demo without an account, so a real model
    // improves the answers without blocking setup. The unattended run still leaves it to the owner.
    optional: true,
    unattended: 'leave',
  },
  {
    id: 'default-model',
    title: 'Pick a default model',
    hint: 'The cheapest available model is offered first; with no account the offline fallback answers until you add one.',
    check: chosen('agent-loop.defaultModel'),
    action: {
      operation: 'config.set',
      input: { key: 'agent-loop.defaultModel', value: '{{model}}' },
      label: 'Use this model',
      prompts: [{ key: 'model', label: 'Model', choicesFrom: { operation: 'models.recommend', path: 'choices' } }],
    },
  },
  {
    // Dogfooding F7: adopted subscriptions are agents, not model routes; nothing used them after `mao setup --yes`.
    id: 'subscription-agent',
    title: 'Run turns on your subscription',
    hint: 'A signed-in subscription (Codex, Claude Code) runs turns through its official CLI at no cost per call: make its agent the default.',
    // Done when no usable subscription is waiting (`agents` empty) or no account plugin answers (absent).
    check: { operation: 'models.recommend', path: 'agents', anyOf: [[], null] },
    action: {
      operation: 'config.set',
      input: { key: 'agent-loop.defaultAgent', value: '{{agent}}' },
      label: 'Use this agent',
      prompts: [{ key: 'agent', label: 'Agent', choicesFrom: { operation: 'models.recommend', path: 'agents' } }],
    },
    optional: true,
  },
  {
    id: 'approvals',
    title: 'Choose what agents may do unasked',
    hint: 'ask: every change asks; auto-edit: file edits run, commands ask; full-access: nothing asks. A thread or project can tighten it later.',
    check: chosen('approvals.mode'),
    action: {
      operation: 'config.set',
      input: { key: 'approvals.mode', value: '{{mode}}' },
      label: 'Set approvals',
      prompts: [{ key: 'mode', label: 'Approval mode', default: 'ask', choices: ['ask', 'auto-edit', 'full-access'] }],
    },
    command: 'mao config set approvals.mode ask',
  },
  {
    id: 'network-sandbox',
    title: 'Network for isolated plugins',
    hint: 'No network sandbox here (sandbox-exec on macOS, unshare on Linux): installed plugins not granted `net` are refused. Grant one plugin the network, or allow them all to run unenforced.',
    check: { operation: 'plugins.isolation', path: 'ok', anyOf: [true] },
    action: {
      operation: 'plugins.allowNetwork',
      input: { target: '{{target}}' },
      label: 'Allow network',
      prompts: [{ key: 'target', label: 'Plugin to grant net (or allowUnenforced for all)', choicesFrom: { operation: 'plugins.isolation', path: 'choices' } }],
    },
    command: 'mao plugins enable <id> --grant net',
    unattended: 'leave',
  },
  {
    id: 'model-account',
    title: 'Add an API-key model account',
    hint: 'Add an account for a model provider; its API key stays an environment variable (MAOCODE_SECRET_<ALIAS>), referenced as secret:<ALIAS>.',
    check: { operation: 'plugins.info', input: { id: 'models' }, path: 'config.accounts' },
    action: {
      operation: 'plugins.configure',
      input: { id: 'models', config: { accounts: [{ id: '{{provider}}', provider: '{{provider}}', apiKey: 'secret:{{secret}}' }] } },
      label: 'Add account',
      prompts: [
        { key: 'provider', label: 'Provider', default: 'anthropic', choices: ['anthropic', 'openai', 'deepseek', 'openrouter'] },
        { key: 'secret', label: 'Secret alias (the key is read from MAOCODE_SECRET_<alias>)', default: 'ANTHROPIC_KEY' },
      ],
    },
    command: 'mao plugins configure models \'{"accounts":[{"id":"anthropic","provider":"anthropic","apiKey":"secret:ANTHROPIC_KEY"}]}\'',
    optional: true,
    unattended: 'leave',
  },
  {
    id: 'first-thread',
    title: 'Start a first thread',
    hint: 'Start a thread: ask the agent something about this project.',
    check: { operation: 'threads.list', input: { limit: 1 }, path: 'threads' },
    action: {
      operation: 'threads.create',
      input: { title: '{{title}}' },
      label: 'Create thread',
      prompts: [{ key: 'title', label: 'Title', default: 'First thread' }],
    },
    command: 'mao chat new "What does this project do?"',
    optional: true,
  },
  {
    // The step that makes `mao serve` work from instinct: the same minting the CLI does on loopback, with the web UI.
    id: 'serve-web',
    title: 'Serve this installation and the web UI',
    hint: 'Mint the owner server token (stored in MAOCODE_HOME/secrets, mode 0600, never printed) and serve on 127.0.0.1; `mao serve` then prints a one-use web login link.',
    check: chosen('server.tokens'),
    action: { operation: 'server.ownerToken', input: {}, label: 'Mint the owner token' },
    command: 'mao serve',
    optional: true,
    // Minting a credential is the owner's decision: unattended setup leaves it, like adopting a login.
    unattended: 'leave',
  },
]

/** The harness's own first-run steps, reported under the plugin id `harness`: `lead` before the plugins' steps, `tail` after. */
export const harnessSteps = { lead: harnessLead, tail: harnessTail }

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isArray = Schema.is(Schema.Array(Schema.Json))

/** The value at a dotted path (`trust.status`, `threads.0`); a missing segment is `null`. */
const valueAt = (value: Schema.Json, path: string | undefined): Schema.Json => {
  if (path === undefined || path === '') return value
  let current: Schema.Json = value
  for (const segment of path.split('.')) {
    if (isArray(current)) current = current[Number(segment)] ?? null
    else if (isRecord(current)) current = current[segment] ?? null
    else return null
  }
  return current
}

/** Present: not null, false, 0, "", [] or {}. */
const isPresent = (value: Schema.Json) =>
  !(
    value === null ||
    value === false ||
    value === 0 ||
    value === '' ||
    (isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0)
  )

const sameJson = (left: Schema.Json, right: Schema.Json) => JSON.stringify(left) === JSON.stringify(right)

const isDone = (step: OnboardingStep, output: Schema.Json) => {
  const value = valueAt(output, step.check.path)
  return step.check.anyOf === undefined ? isPresent(value) : step.check.anyOf.some(expected => sameJson(expected, value))
}

/** Replaces `{{key}}` in every string of a JSON value. */
const fillTemplate = (value: Schema.Json, answers: Readonly<Record<string, string>>): Schema.Json => {
  if (typeof value === 'string') return value.replace(/\{\{(\w+)\}\}/gu, (whole, key: string) => answers[key] ?? whole)
  if (isArray(value)) return value.map(item => fillTemplate(item, answers))
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillTemplate(item, answers)]))
  return value
}

/** A `choicesFrom` output: strings as they are, objects by their `id`. */
const choicesOf = (value: Schema.Json): ReadonlyArray<string> =>
  isArray(value) ? value.flatMap(item => (typeof item === 'string' ? [item] : isRecord(item) && typeof item['id'] === 'string' ? [item['id']] : [])) : []

/** A step's action with its `choicesFrom` prompts filled from their queries: what a channel prompts with. */
interface ResolvedAction {
  readonly operation: string
  readonly input: Schema.Json
  readonly label: string
  readonly prompts: ReadonlyArray<{
    readonly key: string
    readonly label: string
    readonly default: string | null
    readonly choices: ReadonlyArray<string>
  }>
}

/** The step's action with each `choicesFrom` prompt filled from its query; a query that fails leaves the static choices. */
const actionOf = (step: OnboardingStep): Effect.Effect<ResolvedAction | null, never, Kernel> =>
  Effect.gen(function* () {
    if (step.action === undefined) return null
    const kernel = yield* Kernel
    const prompts = yield* Effect.forEach(step.action.prompts ?? [], prompt =>
      Effect.gen(function* () {
        const source = prompt.choicesFrom
        const read =
          source === undefined
            ? undefined
            : yield* Effect.option(kernel.invokeEncoded(source.operation, source.input ?? {}).pipe(Effect.provideService(CheckingOnboarding, true)))
        const decoded = read === undefined ? undefined : Option.flatMap(read, Schema.decodeUnknownOption(Schema.Json))
        const dynamic = decoded === undefined || Option.isNone(decoded) || source === undefined ? undefined : choicesOf(valueAt(decoded.value, source.path))
        const choices = dynamic ?? prompt.choices ?? []
        return { key: prompt.key, label: prompt.label, default: prompt.default ?? choices[0] ?? null, choices }
      }),
    )
    return { operation: step.action.operation, input: step.action.input ?? {}, label: step.action.label, prompts }
  })

/**
 * Set while a check runs: a check may read `plugins.info` (to look at a plugin's config), which must not evaluate
 * onboarding steps again.
 */
export const CheckingOnboarding = Context.Reference<boolean>('maocode/plugin-manager/CheckingOnboarding', { defaultValue: () => false })

/** `<plugin>/<step id>`: how a skipped step is recorded. */
const stepKey = (plugin: string, id: string) => `${plugin}/${id}`

/** The steps whose command is derived from the choice they offer, by the `config set` it would run. */
const derivedCommands = new Map([
  ['harness/default-model', 'mao config set agent-loop.defaultModel'],
  ['harness/subscription-agent', 'mao config set agent-loop.defaultAgent'],
])

/** A value that survives a shell unquoted, so the command it ends can be pasted as printed. */
const commandValue = /^[A-Za-z0-9][A-Za-z0-9._:/@%+=,-]*$/u

/**
 * Dogfooding a1 #3: setup printed `mao config set agent-loop.defaultModel <provider/model>` and `mao config set
 * agent-loop.defaultAgent <codex|claude-code>`, which nobody can paste. For these two steps the command is the `config
 * set` its action would run, with the default its prompt offers once the choices are resolved — the same value the text,
 * the JSON and the web card read. A step with no choice to name (done, unavailable, or a resolved list that is empty)
 * gets null: never a command naming a choice the installation does not have.
 */
const commandOf = (plugin: string, step: OnboardingStep, action: ResolvedAction | null): string | null => {
  const prefix = derivedCommands.get(stepKey(plugin, step.id))
  if (prefix === undefined) return step.command ?? null
  const prompt = action?.prompts[0]
  if (prompt === undefined) return null
  const value = prompt.default
  return value === null || !prompt.choices.includes(value) || !commandValue.test(value) ? null : `${prefix} ${value}`
}

/**
 * The steps that decide whether maocode can answer at all, in the order a first run asks them: trust and a model before
 * the optional extras (archive sources, profiles, a second thread). Setup used to walk them in plugin load order, which
 * buried a usable model under four optional steps.
 */
const essentialOrder: ReadonlyArray<string> = [
  'harness/trust',
  'ai-accounts/adopt-logins',
  'ai-accounts/agent-runtimes',
  'harness/model-source',
  'harness/default-model',
  'harness/subscription-agent',
  'harness/approvals',
  'harness/first-thread',
]

/** The essentials first in `essentialOrder`; every other step keeps its current (plugin load) order. */
const essentialFirst = (steps: ReadonlyArray<OnboardingStepStatus>): ReadonlyArray<OnboardingStepStatus> => {
  const rank = new Map(essentialOrder.map((key, index) => [key, index]))
  const rankOf = (step: OnboardingStepStatus) => rank.get(stepKey(step.plugin, step.id)) ?? essentialOrder.length
  return steps.toSorted((left, right) => rankOf(left) - rankOf(right))
}

/**
 * Runs a step's check through the kernel. A check whose operation is not loaded is unavailable; one that fails is not
 * done. A step the user skipped and that is not done reports `skipped`.
 */
const evaluateStep = (plugin: string, step: OnboardingStep, registered: ReadonlySet<string>, skipped: ReadonlySet<string> = new Set()) =>
  Effect.gen(function* () {
    const base = {
      plugin,
      id: step.id,
      title: step.title,
      optional: step.optional ?? false,
      unattended: step.unattended ?? 'run',
    }
    if (!registered.has(step.check.operation))
      return {
        ...base,
        command: commandOf(plugin, step, null),
        action: null,
        status: 'unavailable',
        hint: `${step.check.operation} is not loaded: enable the plugin that serves it (mao plugins list), then check again.`,
      } satisfies OnboardingStepStatus
    const kernel = yield* Kernel
    const output = yield* Effect.result(
      kernel.invokeEncoded(step.check.operation, step.check.input ?? {}).pipe(Effect.provideService(CheckingOnboarding, true)),
    )
    const json = output._tag === 'Failure' ? Option.none() : Schema.decodeUnknownOption(Schema.Json)(output.success)
    const done = Option.isSome(json) && isDone(step, json.value)
    if (done) return { ...base, command: commandOf(plugin, step, null), action: null, status: 'done', hint: step.hint } satisfies OnboardingStepStatus
    const action = yield* actionOf(step)
    const status = skipped.has(stepKey(plugin, step.id)) ? 'skipped' : 'todo'
    const reported: OnboardingStepStatus = { ...base, command: commandOf(plugin, step, action), action, status, hint: step.hint }
    // What the check saw, so a setup action that ran without taking effect names the state it left behind.
    if (Option.isNone(json)) return reported satisfies OnboardingStepStatus
    return {
      ...reported,
      observed: { operation: step.check.operation, path: step.check.path ?? null, value: valueAt(json.value, step.check.path) },
    } satisfies OnboardingStepStatus
  })

/** Onboarding checks: evaluate a step through the kernel, and fill an action input from prompt answers. */
export class Onboarding {
  static readonly valueAt = valueAt
  static readonly isPresent = isPresent
  static readonly isDone = isDone
  static readonly fillTemplate = fillTemplate
  static readonly evaluateStep = evaluateStep
  static readonly stepKey = stepKey
  static readonly essentialFirst = essentialFirst
}
