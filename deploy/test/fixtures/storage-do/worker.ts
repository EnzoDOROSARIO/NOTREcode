import type { DurableObjectState, DurableObjectStorage } from '@cloudflare/workers-types'
import { durableObject } from '@notrecode/storage-sqlite/durable-object'
import { Cause, Context, Effect, Exit, Layer } from 'effect'
import { SqlClient } from 'effect/sql'
import { type StorageCase, sqlStorageCases } from '../../../../packages/storage/src/testing.ts'
import { CaseQuery } from './contracts.ts'

/**
 * One contract case on the storage this Durable Object owns: the client `@notrecode/storage-sqlite/durable-object` opens
 * (the same client the hosted kernel uses) and the case table `@notrecode/storage/testing` publishes, so workerd runs the
 * cases the Node drivers run, not a copy of them.
 */
const runCase = (storage: DurableObjectStorage, storageCase: StorageCase) =>
  Effect.scoped(Effect.flatMap(Layer.build(durableObject(storage)), context => storageCase.run(Context.get(context, SqlClient.SqlClient))))

const said = (cause: Cause.Cause<unknown>) => {
  const squashed = Cause.squash(cause)
  return squashed instanceof Error ? squashed.message : String(squashed)
}

export interface StorageEnv {
  readonly STORAGE: { getByName(name: string): { fetch(request: Request): Promise<Response> } }
}

/** One Durable Object per case: its SQLite database is the fresh instance the case assumes. */
export class StorageObject {
  readonly #state: DurableObjectState

  constructor(state: DurableObjectState) {
    this.#state = state
  }

  async fetch(request: Request): Promise<Response> {
    const name = new URL(request.url).searchParams.get(CaseQuery) ?? ''
    const storageCase = sqlStorageCases.find(candidate => candidate.name === name)
    if (storageCase === undefined) {
      return Response.json({ ok: false, error: `no storage case named "${name}"` }, { status: 404 })
    }
    const exit = await Effect.runPromise(Effect.exit(runCase(this.#state.storage, storageCase)))
    return Response.json(Exit.isSuccess(exit) ? { ok: true, observation: exit.value } : { ok: false, error: said(exit.cause) })
  }
}

export default {
  fetch: (request: Request, env: StorageEnv): Promise<Response> =>
    env.STORAGE.getByName(new URL(request.url).searchParams.get(CaseQuery) ?? 'default').fetch(request),
}
