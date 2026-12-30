import type { DurableObjectState } from '@cloudflare/workers-types'
import { contribute } from '@notrecode/kernel/contribution'
import { definePlugin } from '@notrecode/kernel/plugin'
import { usageRecord, UsageStoreError } from '@notrecode/runtime-contracts/usage'
import { Effect } from 'effect'
import { type AgentProfileEnv, makeProfileApp, type ProfileApp } from '../../../src/agent-profile.ts'

export interface AgentTurnEnv extends AgentProfileEnv {
  readonly THREADS: { getByName(name: string): { fetch(request: Request): Promise<Response> } }
  readonly NOTRECODE_TOKEN: string
  /** `on` shadows the profile's own meter with one that cannot write, for the case where a call answers and nothing is recorded. */
  readonly AGENT_USAGE_FAILS?: string | undefined
  /** Comma-separated operation ids the loop's agent may call, so a test can make one turn take two model calls. */
  readonly AGENT_TOOLS?: string | undefined
}

/** A meter that answers nothing: what the loop must survive without spending as if the call were free. */
const brokenMeter = () =>
  definePlugin({
    id: 'broken-meter',
    version: '0.0.0',
    operations: [],
    setup: Effect.succeed([
      contribute(usageRecord).impl({
        name: 'fails',
        strength: 'force',
        run: () => Effect.fail(new UsageStoreError({ reason: 'fixture: nothing was written' })),
      }),
    ]),
  })

/**
 * The deployment profile's own object, with whatever `NOTRECODE_AGENT_LOOP` and its limits say: threads only when it is
 * off, the loop beside them when it is on, and a 503 naming the setting when it is on and unfinished.
 */
export class AgentTurnObject {
  readonly #state: DurableObjectState
  readonly #env: AgentTurnEnv
  #app: ProfileApp | undefined

  constructor(state: DurableObjectState, env: AgentTurnEnv) {
    this.#state = state
    this.#env = env
  }

  async fetch(request: Request): Promise<Response> {
    // A store whose meter record is gone: the gate cannot tell whether anything was spent uncounted. Taken after the
    // app is built, so no migration puts the table back.
    if (new URL(request.url).pathname === '/drop-meter') {
      await this.#state.storage.sql.exec('DROP TABLE agent_meter_faults')
      return new Response('dropped')
    }
    this.#app ??= makeProfileApp({
      env: this.#env,
      storage: this.#state.storage,
      token: this.#env.NOTRECODE_TOKEN,
      ...(this.#env.AGENT_USAGE_FAILS === 'on' ? { additionalPlugins: [brokenMeter()] } : {}),
      ...(this.#env.AGENT_TOOLS === undefined ? {} : { agentTools: this.#env.AGENT_TOOLS.split(',') }),
    })
    return this.#app.handler(request)
  }
}

export default {
  fetch: (request: Request, env: AgentTurnEnv): Promise<Response> => env.THREADS.getByName('default').fetch(request),
}
