import { accountTurn, throwawayFolder } from '@notrecode/agent-loop/account-turn'
import { agentsList } from '@notrecode/agent-loop/contracts'
import { type AccountKind, accountsSelect } from '@notrecode/ai-accounts/contracts'
import { defaultAgents } from '@notrecode/ai-accounts/default-agents'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { ModelOneAttempt, modelsAccount, modelsInvoke, providerOf } from '@notrecode/models/contracts'
import type { PickedRoute } from '@notrecode/models/picker-contracts'
import { Efforts } from '@notrecode/runtime-contracts/reasoning-effort'
import { QuotaWait } from '@notrecode/runtime-contracts/quota-wait'
import { Duration, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { defaultMaxOutputTokens } from './config.ts'
import { ThreadTitleRefused, ThreadTitleUnavailable } from './contracts.ts'

export type TitleRoute = PickedRoute

export interface TitleRequest {
  readonly system: string
  readonly prompt: string
  readonly maxOutputTokens?: number
}

const thinkingBudget = { low: 2_048, medium: 8_192, high: 24_576 } as const

/** OpenAI and OpenRouter count thinking inside `maxOutputTokens`; Anthropic raises the limit itself. */
const maxOutputTokensOf = (route: TitleRoute, request: TitleRequest): number => {
  if (request.maxOutputTokens !== undefined) return request.maxOutputTokens
  if (route.effort === null || !['openai', 'openrouter'].includes(providerOf(route.model))) return defaultMaxOutputTokens
  const effort = Efforts.within(route.effort, ['low', 'medium', 'high'] as const)
  return defaultMaxOutputTokens + (effort === undefined ? 0 : thinkingBudget[effort])
}

interface TitleAnswer {
  readonly text: string
  readonly model: string
  readonly costMicros: number
}

const callLimitSeconds = 60

const modelHint = 'Check the account and its CLI or provider, or name another model in Settings › Plugins › Generated titles.'
const missingModel = (model: string) => `the title model ${model} could not answer`
const timedOut = (model: string) => `the title model ${model} did not answer within ${callLimitSeconds} seconds`

const cliKindOf = (agent: string): AccountKind | undefined => Object.entries(defaultAgents).find(([id]) => id === agent)?.[1]

const accountRefusal = (
  model: string,
  kind: string,
  error: {
    readonly _tag: string
    readonly message?: string | undefined
    readonly hint?: string | undefined
    readonly skipped?: ReadonlyArray<{ readonly account: string; readonly reason: string }> | undefined
  },
) => {
  const detail =
    typeof error.message === 'string' && error.message !== ''
      ? error.message
      : error._tag === 'NoAccountAvailable' && error.skipped !== undefined
        ? `no usable ${kind} account${error.skipped.length === 0 ? '' : `: ${error.skipped.map(entry => `${entry.account} (${entry.reason})`).join('; ')}`}`
        : error._tag
  const hint = typeof error.hint === 'string' && error.hint !== '' ? error.hint : modelHint

  return new ThreadTitleUnavailable({ message: `${missingModel(model)}: ${detail}`, hint })
}

const titleAccount = Effect.fn('title cli account')(function* (kernel: KernelShape, agent: string, route: TitleRoute) {
  if (route.account !== null) return route.account
  const kind = cliKindOf(agent)
  if (kind === undefined || Option.isNone(yield* Effect.option(kernel.operation(accountsSelect.id)))) return null

  return yield* kernel.invoke(accountsSelect, { kind, model: route.model }).pipe(
    Effect.map(selection => selection.account.id),
    Effect.catch(error => Effect.fail(accountRefusal(route.model, kind, error))),
  )
})

const externalRuntimeOf = Effect.fn('title external runtime')(function* (kernel: KernelShape, model: string) {
  if (Option.isNone(yield* Effect.option(kernel.operation(agentsList.id)))) return undefined
  const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))

  return agents.find(agent => agent.external === true && model.startsWith(`${agent.id}/`))
})

const accountOf = (kernel: KernelShape, route: TitleRoute) =>
  route.account !== null
    ? Effect.succeed(route.account)
    : kernel.invoke(modelsAccount, { provider: providerOf(route.model), model: route.model }).pipe(Effect.map(account => account?.id))

const invokeApi = Effect.fn('title invoke api')(function* (kernel: KernelShape, route: TitleRoute, account: string | undefined, request: TitleRequest) {
  const collected = yield* kernel
    .stream(modelsInvoke, {
      model: route.model,
      ...(account === undefined ? {} : { account }),
      ...(route.effort === null ? {} : { reasoningEffort: route.effort }),
      system: request.system,
      messages: [{ role: 'user', content: request.prompt }],
      maxOutputTokens: maxOutputTokensOf(route, request),
    })
    .pipe(Stream.provideService(ModelOneAttempt, true), Stream.runCollect, Effect.timeoutOption(Duration.seconds(callLimitSeconds)))
  if (Option.isNone(collected))
    return yield* new ThreadTitleUnavailable({
      message: timedOut(route.model),
      hint: 'Retry once, or pick another title model in Settings › Plugins › Generated titles.',
    })
  const parts = collected.value
  const text = parts.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
  const finish = parts.find(part => part._tag === 'Finish')
  if (finish === undefined)
    return yield* new ThreadTitleRefused({
      answer: text.slice(0, 200),
      message: `the title model ${route.model} answered no title`,
      hint: 'Retry once; if it happens again, name another model in Settings › Plugins › Generated titles.',
    })

  return { text, model: finish.model, costMicros: finish.costMicros } satisfies TitleAnswer
})

const invokeCli = (kernel: KernelShape, agent: string, route: TitleRoute, request: TitleRequest) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
      const path = yield* Effect.serviceOption(Path.Path)
      if (Option.isNone(fs) || Option.isNone(path))
        return yield* new ThreadTitleUnavailable({
          message: missingModel(route.model),
          hint: 'Run the title turn on a host with a filesystem, or pick another title model in Settings › Plugins › Generated titles.',
        })
      const account = yield* titleAccount(kernel, agent, route)
      const folder = yield* throwawayFolder({ fs: fs.value, path: path.value, scratchRoot: undefined, prefix: 'thread-title-' })
      const turn = yield* accountTurn({
        kernel,
        agent,
        account,
        model: route.model,
        effort: route.effort,
        isolation: 'no-tools',
        folder,
        title: 'Thread title',
        prompt: `${request.system}\n\n${request.prompt}`,
        timeoutSeconds: callLimitSeconds,
      })
      if (turn.stopped !== null)
        return yield* new ThreadTitleUnavailable({
          message: timedOut(route.model),
          hint: 'Retry once, or pick another title model in Settings › Plugins › Generated titles.',
        })
      if (turn.state === 'waiting') {
        const until = QuotaWait.until({ state: turn.state, pendingWait: turn.pendingWait })
        if (turn.pendingWait?.key.startsWith(QuotaWait.resetKey) === true)
          return yield* new ThreadTitleUnavailable({
            message: `${missingModel(route.model)}: account limit reached${until === null ? '' : `; resets at ${new Date(until).toISOString()}`}`,
            hint: 'Choose another account or model in Settings › Plugins › Generated titles, or wait for the limit to reset.',
          })
        return yield* new ThreadTitleUnavailable({
          message: `${missingModel(route.model)}: the account must be signed in again`,
          hint: 'Sign the account in again, or choose another account or model in Settings › Plugins › Generated titles.',
        })
      }
      if (turn.state !== 'completed')
        return yield* new ThreadTitleUnavailable({
          message: `${missingModel(route.model)}: ${turn.reason ?? `the turn ended ${turn.state}`}`,
          hint: modelHint,
        })

      return { text: turn.reply, model: route.model, costMicros: turn.usage.costMicros } satisfies TitleAnswer
    }),
  ).pipe(
    Effect.catchTag('AccountTurnFailed', error =>
      Effect.fail(new ThreadTitleUnavailable({ message: `${missingModel(route.model)}: ${error.message}`, hint: modelHint })),
    ),
    Effect.catchTag('PlatformError', error =>
      Effect.fail(new ThreadTitleUnavailable({ message: `${missingModel(route.model)}: ${error.message}`, hint: modelHint })),
    ),
  )

export const callTitleModel = Effect.fn('title call model')(function* (kernel: KernelShape, route: TitleRoute, request: TitleRequest) {
  const external = yield* externalRuntimeOf(kernel, route.model)
  if (external !== undefined) return yield* invokeCli(kernel, external.id, route, request)
  const account = yield* accountOf(kernel, route)

  return yield* invokeApi(kernel, route, account, request)
})
