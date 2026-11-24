import { Kernel } from '@maocode/kernel'
import type { OnboardingStep } from '@maocode/runtime'
import { Context, Effect, Schema } from 'effect'
import type { OnboardingStepStatus } from './contracts.ts'

/** The harness's own first-run steps, reported under the plugin id `harness`. */
export const harnessSteps: ReadonlyArray<OnboardingStep> = [
  {
    id: 'trust',
    title: 'Trust this project',
    hint: 'Trust the project so its .maocode/ config and plugins load; you see what would load first.',
    check: { operation: 'runtime.info', path: 'trust.status', anyOf: ['trusted', null] },
    action: { operation: 'trust.grant', input: { confirm: true }, label: 'Trust project' },
    command: 'mao trust',
  },
  {
    id: 'model-account',
    title: 'Add a model account',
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
]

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

const actionOf = (step: OnboardingStep): OnboardingStepStatus['action'] =>
  step.action === undefined
    ? null
    : {
        operation: step.action.operation,
        input: step.action.input ?? {},
        label: step.action.label,
        prompts: (step.action.prompts ?? []).map(prompt => ({
          key: prompt.key,
          label: prompt.label,
          default: prompt.default ?? null,
          choices: prompt.choices ?? [],
        })),
      }

/**
 * Set while a check runs: a check may read `plugins.info` (to look at a plugin's config), which must not evaluate
 * onboarding steps again.
 */
export const CheckingOnboarding = Context.Reference<boolean>('maocode/plugin-manager/CheckingOnboarding', { defaultValue: () => false })

/** Runs a step's check through the kernel. A check whose operation is not loaded, or that fails, is not done. */
const evaluateStep = (plugin: string, step: OnboardingStep, registered: ReadonlySet<string>) =>
  Effect.gen(function* () {
    const base = {
      plugin,
      id: step.id,
      title: step.title,
      optional: step.optional ?? false,
      command: step.command ?? null,
      action: actionOf(step),
    }
    if (!registered.has(step.check.operation))
      return {
        ...base,
        status: 'unavailable',
        hint: `${step.check.operation} is not loaded: enable the plugin that serves it (mao plugins list), then check again.`,
      } satisfies OnboardingStepStatus
    const kernel = yield* Kernel
    const output = yield* Effect.result(
      kernel.invokeEncoded(step.check.operation, step.check.input ?? {}).pipe(Effect.provideService(CheckingOnboarding, true)),
    )
    if (output._tag === 'Failure') return { ...base, status: 'todo', hint: step.hint } satisfies OnboardingStepStatus
    const json = Schema.decodeUnknownOption(Schema.Json)(output.success)
    const done = json._tag === 'Some' && isDone(step, json.value)
    return { ...base, status: done ? 'done' : 'todo', hint: step.hint } satisfies OnboardingStepStatus
  })

/** Onboarding checks: evaluate a step through the kernel, and fill an action input from prompt answers. */
export class Onboarding {
  static readonly valueAt = valueAt
  static readonly isPresent = isPresent
  static readonly isDone = isDone
  static readonly fillTemplate = fillTemplate
  static readonly evaluateStep = evaluateStep
}
