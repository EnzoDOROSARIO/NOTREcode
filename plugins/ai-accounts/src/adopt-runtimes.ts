import { contribute, Kernel, whenLoaded } from '@maocode/kernel'
import { Effect } from 'effect'
import { accountsAdopt, type AccountKind } from './contracts.ts'

/** The plugin that runs a subscription's turns through its official CLI: `agent-runtimes` registers each CLI's agent. */
const runtimesPlugin = 'agent-runtimes'

const isLoaded = (agent: string) => Effect.flatMap(Effect.service(Kernel), kernel => Effect.isSuccess(kernel.invokeEncoded('agents.get', { id: agent })))

/**
 * Daily-drive P3: a fresh setup adopted the Claude and Codex logins while no picker could use them, because their
 * runtime stayed off, so Explain this repo defaulted to a paid API model. Adopting a login whose agent is not loaded
 * turns the runtimes on in the same call (`runtimesEnabled`), and the subscription becomes setup's first start.
 * Best effort: without the plugin manager, or when enabling fails, the adoption stands and setup's own runtimes step asks.
 */
export const adoptTurnsRuntimesOn = (agents: Readonly<Record<string, Exclude<AccountKind, 'api'>>>) =>
  contribute(accountsAdopt).finalize({
    name: 'turn-runtimes-on',
    map: output =>
      Effect.gen(function* () {
        const kinds = new Set(output.adopted.map(account => account.kind))
        const wanted = Object.entries(agents).flatMap(([agent, kind]) => (kinds.has(kind) ? [agent] : []))
        if (wanted.length === 0) return output
        const missing = yield* Effect.filter(wanted, agent => Effect.map(isLoaded(agent), loaded => !loaded))
        if (missing.length === 0) return output
        const kernel = yield* Kernel
        const enabled = yield* Effect.isSuccess(kernel.invokeEncoded('plugins.enable', { id: runtimesPlugin }))
        return enabled ? { ...output, runtimesEnabled: true } : output
      }),
  })

/** Only where the account store's adopt is loaded: a profile without it has nothing to finalize. */
export const adoptRuntimes = (agents: Readonly<Record<string, Exclude<AccountKind, 'api'>>>) => whenLoaded(adoptTurnsRuntimesOn(agents))
