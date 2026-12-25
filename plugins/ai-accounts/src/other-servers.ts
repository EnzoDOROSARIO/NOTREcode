import { type Duration, Effect, Schedule, Semaphore } from 'effect'
import type { SqlClient } from 'effect/sql'
import type { AccountChange } from './contracts.ts'

/** One account's rows as text: what it is, what was read of it, and that reading without the times it was taken at. */
interface StoredText {
  readonly account: string
  readonly state: string
  readonly untimed: string
}

type Stored = ReadonlyMap<string, StoredText>

/** The times inside a stored reading: a re-read that found the account as it was moves only these. */
const readingTimes = /"(?:checkedAt|fullReadAt|lowerSaidAt)":\d+/gu

const changeOf = (before: StoredText | undefined, after: StoredText | undefined): AccountChange['change'] | null => {
  if (after === undefined) return 'removed'
  if (before === undefined) return 'added'
  if (before.account !== after.account) return 'updated'
  if (before.untimed !== after.untimed) return 'state'
  return before.state === after.state ? null : 'checked'
}

/**
 * The changes other servers of this installation write to the accounts. A write is announced in the process that made it,
 * and several servers drive turns on one database: without this a page shows the quota its own server last heard of. While
 * someone watches, the rows are compared with what was last announced.
 */
export const makeOtherServers = (sql: SqlClient.SqlClient) => {
  /** What was last announced of every account; `null` while nobody watches. */
  let announced: Map<string, StoredText> | null = null
  /** One comparison at a time, so a write made here is never compared with rows read before it. */
  const comparing = Semaphore.makeUnsafe(1)

  const read = Effect.map(
    sql<{
      readonly id: string
      readonly auth: string | null
      readonly quota: string | null
      readonly exhausted_until: number | null
      readonly exhausted_reason: string | null
    }>`SELECT a.*, m.settings AS model_settings, s.auth, s.quota, s.exhausted_until, s.exhausted_reason
      FROM ai_accounts a LEFT JOIN ai_accounts_state s ON s.account_id = a.id LEFT JOIN ai_accounts_model_settings m ON m.account_id = a.id`,
    (rows): Stored =>
      new Map(
        rows.map(({ auth, quota, exhausted_until, exhausted_reason, ...account }) => {
          const state = [auth ?? '', quota ?? '', exhausted_until ?? '', exhausted_reason ?? ''].join('\n')
          return [account.id, { account: JSON.stringify(account), state, untimed: state.replaceAll(readingTimes, '') }]
        }),
      ),
  )

  /** Marks what this server wrote as announced, so its own watch does not announce it a second time. */
  const wroteHere = (accounts: ReadonlyArray<string>) =>
    Effect.suspend(() =>
      announced === null
        ? Effect.void
        : comparing.withPermit(
            Effect.map(read, stored => {
              for (const account of accounts) {
                const text = stored.get(account)
                if (text === undefined) announced?.delete(account)
                else announced?.set(account, text)
              }
            }),
          ),
    ).pipe(Effect.ignore)

  const compare = comparing.withPermit(
    Effect.map(read, (stored): ReadonlyArray<AccountChange> => {
      const changed = [...new Set([...(announced?.keys() ?? []), ...stored.keys()])].flatMap(account => {
        const change = announced === null ? null : changeOf(announced.get(account), stored.get(account))
        return change === null ? [] : [{ account, change }]
      })
      announced = new Map(stored)

      return changed
    }),
  )

  /**
   * Hands `found` what each comparison finds, every `every`, until the scope closes. Answers once the first one was made:
   * a change after that is found by the next. A read that fails is tried again at the next one.
   */
  const follow = (options: { readonly every: Duration.Input; readonly found: (changes: ReadonlyArray<AccountChange>) => Effect.Effect<unknown> }) =>
    Effect.gen(function* () {
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          announced = null
        }),
      )
      yield* Effect.retry(compare, { schedule: Schedule.spaced(options.every) }).pipe(Effect.orDie)
      const next = Effect.sleep(options.every).pipe(Effect.andThen(compare), Effect.flatMap(options.found), Effect.ignore)
      yield* Effect.forkScoped(Effect.forever(next))
    })

  return { wroteHere, follow }
}
