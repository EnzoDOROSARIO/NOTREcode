import { inboxCounts } from '@maocode/inbox/contracts'
import { runtimeInfo } from '@maocode/runtime'
import { Config, Effect, Option } from 'effect'
import { withCaller } from '../caller.ts'
import { contextVariables } from '../context-env.ts'
import { Output, render } from '../output.ts'
import type { RemoteTarget } from '../remote-flags.ts'

/** The `MAO_*` variables a turn exported into this shell, so `mao status` inside an agent's command says where it is. */
const contextFromEnvironment = Effect.forEach(contextVariables, name =>
  Config.option(Config.String(name)).pipe(
    Effect.map(value => [name, Option.getOrUndefined(value)] as const),
    Effect.orElseSucceed(() => [name, undefined] as const),
  ),
)

/**
 * One compact status block: what the runtime booted, where its data is, which plugins are on, whether the project is
 * trusted, and what waits in the inbox (`null` when the inbox built-in is off). With `--remote` it describes the running
 * server instead (its profile, its boot time, the participant its token runs as); the `MAO_*` variables stay this
 * shell's, because they say where this command ran.
 */
export const runStatus = (target: RemoteTarget) =>
  withCaller(target, { capabilities: [] }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const info = yield* caller.invoke(runtimeInfo, {})
      const inboxOn = info.plugins.builtin.includes('inbox')
      const inbox = inboxOn ? yield* caller.invoke(inboxCounts, {}) : null
      const context = (yield* contextFromEnvironment).filter(([, value]) => value !== undefined)
      yield* render(
        { ...info, inbox },
        Effect.gen(function* () {
          const boot = info.bootMillis === null ? '' : ` · boot ${info.bootMillis} ms`
          yield* out.line(`maocode ${info.profile}${boot}`)
          yield* out.line(`home    ${info.home}`)
          yield* out.line(`who     ${info.participant.id} (${info.participant.kind})`)
          yield* out.line(`project ${info.project ?? '(none)'}`)
          yield* out.line(`sqlite  ${info.sqlite}`)
          yield* out.line(`plugins ${info.plugins.load} · builtins ${info.plugins.builtin.join(', ')}`)
          yield* out.line(`approvals ${info.approvals}`)
          if (info.trust !== null)
            yield* out.line(`trust   ${info.trust.status} (${info.trust.source})${info.trust.hint === null ? '' : ` · ${info.trust.hint}`}`)
          if (inbox !== null) yield* out.line(`inbox   ${inbox.unread} unread · ${inbox.needsYou} need you${inbox.unread > 0 ? ' · mao inbox' : ''}`)
          if (info.server !== null) yield* out.line(`server  ${info.server.url}`)
          for (const [name, value] of context) yield* out.line(`${name} ${value}`)
        }),
      )
    }),
  )
