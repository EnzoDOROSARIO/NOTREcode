import { inboxCounts } from '@maocode/inbox/contracts'
import { modelsRecommend } from '@maocode/models/contracts'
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
 * What `plugins.load` actually switches off. The setting names the plugin *files*; the builtins are loaded whatever it
 * says, so a bare `off` next to forty builtin ids read as "plugins are disabled" and contradicted itself.
 */
const loadLine = (load: string) =>
  load === 'off'
    ? 'off: no plugin file loads, the builtins below do'
    : load === 'once'
      ? 'once: plugin files load at boot'
      : 'watch: plugin files reload as you edit them'

/** The model a turn would use: the id, and the next step when nothing answers yet. */
const modelLine = (model: { readonly recommended: string; readonly usable: boolean } | null) => {
  if (model === null) return null
  if (model.usable) return model.recommended
  return `${model.recommended} (nothing answers yet: mao setup)`
}

/**
 * One compact status block: what the runtime booted, where its data is, which plugins are on, which model answers a
 * turn, whether the project is trusted, and what waits in the inbox (`null` when the inbox built-in is off). With
 * `--remote` it describes the running server instead (its profile, its boot time, the participant its token runs as);
 * the `MAO_*` variables stay this shell's, because they say where this command ran.
 */
export const runStatus = (target: RemoteTarget) =>
  withCaller(target, { capabilities: [] }, caller =>
    Effect.gen(function* () {
      const out = yield* Output
      const info = yield* caller.invoke(runtimeInfo, {})
      const { builtin } = info.plugins
      const inboxOn = builtin.includes('inbox')
      const inbox = inboxOn ? yield* caller.invoke(inboxCounts, {}) : null
      // Whatever the model plugin offers, or nothing when it is off: the first thing a new installation has not set up.
      const model = builtin.includes('models')
        ? yield* caller.invoke(modelsRecommend, {}).pipe(
            Effect.map(modelLine),
            Effect.orElseSucceed(() => null),
          )
        : null
      const context = (yield* contextFromEnvironment).filter(([, value]) => value !== undefined)
      yield* render(
        { ...info, inbox, model },
        Effect.gen(function* () {
          const boot = info.bootMillis === null ? '' : ` · boot ${info.bootMillis} ms`
          yield* out.line(`maocode ${info.profile}${boot}`)
          yield* out.line(`home    ${info.home}`)
          yield* out.line(`who     ${info.participant.id} (${info.participant.kind})`)
          yield* out.line(`project ${info.project ?? '(none)'}`)
          yield* out.line(`sqlite  ${info.sqlite}`)
          yield* out.line(`plugins ${loadLine(info.plugins.load)}`)
          yield* out.line(`builtins ${builtin.join(', ')}`)
          if (model !== null) yield* out.line(`model   ${model}`)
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
