import { accountTurn, throwawayFolder } from '@notrecode/agent-loop/account-turn'
import { agentsList } from '@notrecode/agent-loop/contracts'
import { type AccountKind, accountsSelect } from '@notrecode/ai-accounts/contracts'
import { defaultAgents } from '@notrecode/ai-accounts/default-agents'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { ModelOneAttempt, modelsAccount, modelsInvoke, providerOf } from '@notrecode/models/contracts'
import type { PickedRoute } from '@notrecode/models/picker-contracts'
import { QuotaWait } from '@notrecode/runtime-contracts/quota-wait'
import { Duration, Effect, FileSystem, Option, Path, Stream } from 'effect'
import { ThreadTitleRefused, ThreadTitleUnavailable } from './contracts.ts'

/** Where a title is asked of: the model, who pays for it and how long it thinks. */
export type TitleRoute = PickedRoute

export interface TitleRequest {
  readonly system: string
  readonly prompt: string
  readonly maxOutputTokens: number
}

interface TitleAnswer {
  readonly text: string
  readonly model: string
  readonly costMicros: number
}

/** One title call, API or CLI, gets this long before it is stopped; both paths share it. */
const callLimitSeconds = 60

/** The hint every title-model failure gives, so the next step names the setting that changes the model. */
const modelHint = 'Check the account and its CLI or provider, or name another model in Settings › Generated titles.'
const missingModel = (model: string) => `the title model ${model} could not answer`
const timedOut = (model: string) => `the title model ${model} did not answer within ${callLimitSeconds} seconds`

/** The account kind a CLI agent runs as, when this installation knows one (`@notrecode/ai-accounts`). */
const cliKindOf = (agent: string): AccountKind | undefined => Object.entries(defaultAgents).find(([id]) => id === agent)?.[1]

/** Why `accounts.select` refused to choose an account for a title turn, kept in the title error's words. */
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

/**
 * The account a CLI title turn runs as: the route's pinned one, else the best usable account of the CLI's kind through
 * `accounts.select` when that plugin is loaded. Null leaves the route's own (the CLI's ambient login) when not.
 */
const titleAccount = Effect.fn('title cli account')(function* (kernel: KernelShape, agent: string, route: TitleRoute) {
  if (route.account !== null) return route.account
  const kind = cliKindOf(agent)
  if (kind === undefined || Option.isNone(yield* Effect.option(kernel.operation(accountsSelect.id)))) return null

  return yield* kernel.invoke(accountsSelect, { kind, model: route.model }).pipe(
    Effect.map(selection => selection.account.id),
    Effect.catch(error => Effect.fail(accountRefusal(route.model, kind, error))),
  )
})

/** The external CLI runtime a route's model names, when this installation has that runtime loaded. */
const externalRuntimeOf = Effect.fn('title external runtime')(function* (kernel: KernelShape, model: string) {
  if (Option.isNone(yield* Effect.option(kernel.operation(agentsList.id)))) return undefined
  const agents = yield* kernel.invoke(agentsList, {}).pipe(Effect.orElseSucceed(() => []))

  return agents.find(agent => agent.external === true && model.startsWith(`${agent.id}/`))
})

/** The account that pays for a call, when the route did not pin one: `models.account` answers the best usable one. */
const accountOf = (kernel: KernelShape, route: TitleRoute) =>
  route.account !== null
    ? Effect.succeed(route.account)
    : kernel.invoke(modelsAccount, { provider: providerOf(route.model), model: route.model }).pipe(Effect.map(account => account?.id))

/** One API model call, with the route's account and effort; one attempt, no local retry or fallback. */
const invokeApi = Effect.fn('title invoke api')(function* (kernel: KernelShape, route: TitleRoute, account: string | undefined, request: TitleRequest) {
  const collected = yield* kernel
    .stream(modelsInvoke, {
      model: route.model,
      ...(account === undefined ? {} : { account }),
      ...(route.effort === null ? {} : { reasoningEffort: route.effort }),
      system: request.system,
      messages: [{ role: 'user', content: request.prompt }],
      maxOutputTokens: request.maxOutputTokens,
    })
    .pipe(Stream.provideService(ModelOneAttempt, true), Stream.runCollect, Effect.timeoutOption(Duration.seconds(callLimitSeconds)))
  if (Option.isNone(collected))
    return yield* new ThreadTitleUnavailable({
      message: timedOut(route.model),
      hint: 'Retry once, or pick another title model in Settings › Generated titles.',
    })
  const parts = collected.value
  const text = parts.flatMap(part => (part._tag === 'TextDelta' ? [part.delta] : [])).join('')
  const finish = parts.find(part => part._tag === 'Finish')
  if (finish === undefined)
    return yield* new ThreadTitleRefused({
      answer: text.slice(0, 200),
      message: `the title model ${route.model} answered no title`,
      hint: 'Retry once; if it happens again, name another model in Settings › Generated titles.',
    })

  return { text, model: finish.model, costMicros: finish.costMicros } satisfies TitleAnswer
})

/** One isolated CLI turn on a subscription model's runtime, with the route's account and effort; one attempt. */
const invokeCli = (kernel: KernelShape, agent: string, route: TitleRoute, request: TitleRequest) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
      const path = yield* Effect.serviceOption(Path.Path)
      if (Option.isNone(fs) || Option.isNone(path))
        return yield* new ThreadTitleUnavailable({
          message: missingModel(route.model),
          hint: 'Run the title turn on a host with a filesystem, or pick another title model in Settings › Generated titles.',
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
          hint: 'Retry once, or pick another title model in Settings › Generated titles.',
        })
      if (turn.state === 'waiting') {
        const until = QuotaWait.until({ state: turn.state, pendingWait: turn.pendingWait })
        if (turn.pendingWait?.key.startsWith(QuotaWait.resetKey) === true)
          return yield* new ThreadTitleUnavailable({
            message: `${missingModel(route.model)}: account limit reached${until === null ? '' : `; resets at ${new Date(until).toISOString()}`}`,
            hint: 'Choose another account or model in Settings › Generated titles, or wait for the limit to reset.',
          })
        return yield* new ThreadTitleUnavailable({
          message: `${missingModel(route.model)}: the account must be signed in again`,
          hint: 'Sign the account in again, or choose another account or model in Settings › Generated titles.',
        })
      }
      if (turn.state !== 'completed')
        return yield* new ThreadTitleUnavailable({
          message: `${missingModel(route.model)}: ${turn.reason ?? `the turn ended ${turn.state}`}`,
          hint: modelHint,
        })

      return { text: turn.reply, model: route.model, costMicros: 0 } satisfies TitleAnswer
    }),
  ).pipe(
    Effect.catchTag('AccountTurnFailed', error =>
      Effect.fail(new ThreadTitleUnavailable({ message: `${missingModel(route.model)}: ${error.message}`, hint: modelHint })),
    ),
    Effect.catchTag('PlatformError', error =>
      Effect.fail(new ThreadTitleUnavailable({ message: `${missingModel(route.model)}: ${error.message}`, hint: modelHint })),
    ),
  )

/**
 * Asks the title route once: a CLI subscription model (`agents.list` names its external runtime) through one isolated
 * `agent.run` turn, any other through one `models.invoke` call. A route with no account uses the best usable one.
 */
export const callTitleModel = Effect.fn('title call model')(function* (kernel: KernelShape, route: TitleRoute, request: TitleRequest) {
  const external = yield* externalRuntimeOf(kernel, route.model)
  if (external !== undefined) return yield* invokeCli(kernel, external.id, route, request)
  const account = yield* accountOf(kernel, route)

  return yield* invokeApi(kernel, route, account, request)
})
