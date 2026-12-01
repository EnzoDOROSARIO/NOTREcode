import { Kernel } from '@maocode/kernel'
import { type SourceEvent, SourceFailed, triggerSource } from '@maocode/triggers'
import { Duration, Effect, Option, Schema, Stream } from 'effect'
import { type AccountView, accountsList, type Quota } from './contracts.ts'

/** Where an account stands, as far as a trigger cares: under its line, out of plan, or fine. */
const Level = Schema.Literals(['ok', 'low', 'exhausted'])
type Level = typeof Level.Type

/** What fires: crossing the line, running out, or coming back. */
type Crossing = 'low' | 'exhausted' | 'recovered'

const QuotaConfig = Schema.Struct({
  account: Schema.optionalKey(Schema.String).annotate({ description: 'One account id, as `mao accounts list` prints it; default every account.' }),
  belowPercent: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 100 }))).annotate({ description: 'Default 10.' }),
  everyMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 10, maximum: 3_600_000 }))).annotate({ description: 'Default 300000.' }),
})

const CursorShape = Schema.Struct({ levels: Schema.Record(Schema.String, Level) })
const decodeCursor = Schema.decodeUnknownOption(CursorShape)

const checkpoint = (levels: Readonly<Record<string, Level>>): SourceEvent => ({
  key: null,
  subject: null,
  summary: '',
  data: null,
  cursor: { levels },
  checkpoint: true,
})

const levelOf = (quota: Quota, belowPercent: number): Level => {
  if (quota.exhausted) return 'exhausted'
  if (quota.remainingPercent !== null && quota.remainingPercent < belowPercent) return 'low'
  return 'ok'
}

/** What a level change is worth an event, or null: entering `low` or `exhausted`, or leaving either for `ok`. */
const crossing = (previous: Level | undefined, next: Level): Crossing | null => {
  if (next === 'low' && previous !== 'low') return 'low'
  if (next === 'exhausted' && previous !== 'exhausted') return 'exhausted'
  if (next === 'ok' && (previous === 'low' || previous === 'exhausted')) return 'recovered'
  return null
}

const fired = (accountId: string, quota: Quota, event: Crossing, levels: Readonly<Record<string, Level>>): SourceEvent => ({
  key: `quota:${accountId}:${event}:${quota.checkedAt}`,
  subject: `account:${accountId}`,
  summary: `${accountId} quota ${event}${quota.remainingPercent === null ? '' : ` (${quota.remainingPercent}% left)`}`,
  data: { account: accountId, event, remainingPercent: quota.remainingPercent, exhaustedUntil: quota.exhaustedUntil },
  cursor: { levels },
})

/** The level of every account a reading covers; an account with no reading keeps the one it had. */
const observed = (views: ReadonlyArray<AccountView>, previous: Readonly<Record<string, Level>>, belowPercent: number) => {
  const levels = { ...previous }
  const crossed: Array<{ readonly account: string; readonly quota: Quota; readonly event: Crossing }> = []
  for (const view of views) {
    const quota = view.quota
    if (quota === null || quota.state === 'unknown') continue
    const level = levelOf(quota, belowPercent)
    const event = crossing(previous[view.account.id], level)
    levels[view.account.id] = level
    if (event !== null) crossed.push({ account: view.account.id, quota, event })
  }
  return { levels, events: crossed.map(({ account, quota, event }) => fired(account, quota, event, levels)) }
}

const failed = (error: { readonly _tag: string }) =>
  new SourceFailed({
    type: 'accounts.quota',
    message: error._tag,
    hint: 'The quota source reads accounts.list; check that the ai-accounts plugin is loaded and `mao accounts list` answers.',
  })

/**
 * `accounts.quota`: an account crossed a quota line, read from the quota the accounts plugin last recorded. It never
 * calls `accounts.quota` or `accounts.refresh` (they run the provider's CLI and may spend a request): the reading comes
 * from whatever last probed the account. The first poll only records where every account stands, so a trigger created
 * on an already-spent plan does not fire for a crossing that happened before it existed.
 */
export const accountQuotaSource = triggerSource({
  type: 'accounts.quota',
  description:
    'An AI account crossed a quota line: low (remaining below belowPercent), exhausted, or recovered. Reads the recorded quota of accounts.list; never runs a CLI.',
  config: QuotaConfig,
  describe: config => ({
    summary: `${config.account ?? 'every account'}: quota below ${config.belowPercent ?? 10}%, exhausted, or recovered`,
  }),
  events: (config, context) => {
    const belowPercent = config.belowPercent ?? 10
    const everyMs = config.everyMs ?? 300_000
    // `levels: null` is the first poll of this run: it records where every account stands and fires nothing.
    const start = { levels: Option.getOrNull(Option.map(decodeCursor(context.cursor), cursor => cursor.levels)) }
    return Stream.paginate(start, state =>
      Effect.gen(function* () {
        if (state.levels !== null) yield* Effect.sleep(Duration.millis(everyMs))
        const kernel = yield* Kernel
        const listed = yield* Effect.mapError(kernel.invoke(accountsList, {}), failed)
        const views = config.account === undefined ? listed : listed.filter(view => view.account.id === config.account)
        if (state.levels === null) {
          const { levels } = observed(views, {}, belowPercent)
          return [[checkpoint(levels)], Option.some({ levels })] as const
        }
        const { levels, events } = observed(views, state.levels, belowPercent)
        // A poll that crossed nothing still moves the cursor, so a restart compares against what was last seen.
        return [events.length === 0 ? [checkpoint(levels)] : events, Option.some({ levels })] as const
      }),
    )
  },
})
