import { Effect, Schema } from 'effect'
import { PlacementRules, type ActiveCount, type PlacementInput } from './placement.ts'

/**
 * Quota-gated placement: the advisory half of "which recorded account can start this order". The plain placement answers
 * where a session fits; this one also answers whether an account on that host has room left, from a projection the
 * operator writes by hand — because a subscription's quota lives behind an authorized `accounts.list`, never in this
 * repository and never in a secret reference this tool could resolve.
 *
 * It previews only. A positive reading is evidence that an account *could* start an order minutes ago; the launch that
 * spends it needs a new reading and the same account binding, which is why nothing here spawns, polls or marks a row
 * dispatched.
 */

/** A reading older than this is history: the account may have been spent five minutes of work ago. */
const freshnessMs = 5 * 60_000

/** Finite bounds, so one malformed projection cannot make the preview quadratic in rows nobody checked. */
const maxReadingsPerHost = 32
const maxReadings = 128

export class QuotaEvidenceInvalid extends Schema.TaggedError<QuotaEvidenceInvalid>()('QuotaEvidenceInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const invalid = (message: string, hint: string) => new QuotaEvidenceInvalid({ message, hint })

/**
 * One row of the projection. Every field is required and unknown fields are refused: a typo in `exhausted` must fail at
 * load, not read as "not exhausted" and spend the allowance of an account that is already done.
 */
const ReadingSchema = Schema.Struct({
  host: Schema.String,
  account: Schema.String,
  route: Schema.String,
  checkedAt: Schema.Number,
  remainingPercent: Schema.Number,
  exhausted: Schema.Boolean,
  resetAt: Schema.NullOr(Schema.Number),
})

const EvidenceSchema = Schema.Struct({ readings: Schema.Array(ReadingSchema) })

type QuotaReading = Schema.Schema.Type<typeof ReadingSchema>

/** Decode the operator's JSON. Cross-field rules that need a config (host names, the chosen route) wait for `placeWithQuota`. */
const decodeEvidence = (text: string) =>
  Effect.gen(function* () {
    const trimmed = text.trim()
    // `{ "readings": [] }` is a legitimate projection on a fresh installation: no account has been read yet, so every
    // host's quota is unknown rather than free. Only a blank file is a mistake.
    const body = trimmed === '' ? '{"readings":[]}' : trimmed
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(EvidenceSchema), { onExcessProperty: 'error' })(body).pipe(
      Effect.mapError(error =>
        invalid(
          `The quota file does not match its schema: ${String(error.message).split('\n')[0]}`,
          'Write one row per host and account with host, account, route, checkedAt, remainingPercent, exhausted and resetAt (null when unknown); unknown fields are refused on purpose.',
        ),
      ),
    )
  })

export interface QuotaPlacementInput extends PlacementInput {
  /** The route the readings speak for: a projection mixes providers, so the caller says which one this placement is. */
  readonly route: string
  readonly readings: ReadonlyArray<QuotaReading>
  /** Handed in, never read from a clock: the freshness rule is then a pure function a test can pin. */
  readonly now: number
}

interface QuotaAssignment {
  readonly host: string
  readonly account: string
}

interface QuotaPlacement {
  /** One host and one account per session, in the order the sessions should start. */
  readonly assignments: ReadonlyArray<QuotaAssignment>
  readonly unplaced: number
  /** Active counts naming a host the config does not have; the same report the plain placement publishes. */
  readonly unknown: ReadonlyArray<string>
  /** Hosts whose active count could not be trusted; either way they carry no room. */
  readonly invalidCounts: ReadonlyArray<string>
  /**
   * The earliest moment a spent account comes back, when every remaining viable host is spent. Null when a reading says
   * nothing about a future reset: a percentage alone cannot promise a time.
   */
  readonly accountReadyAt: number | null
  /** Why the last session had nowhere to go; null when every session got a host and an account. */
  readonly blocked: 'capacity' | 'quota-exhausted' | 'quota-unknown' | null
}

const nonEmpty = (value: string) => value.trim() !== ''

/**
 * The rules a Schema cannot state: a row names a host this config has and the route this placement asked for, one account
 * backs one host, and the numbers are ones an operator could actually have read.
 */
const validateReadings = (input: QuotaPlacementInput) =>
  Effect.gen(function* () {
    if (input.readings.length > maxReadings) {
      return yield* Effect.fail(
        invalid(
          `The quota file carries ${input.readings.length} readings; the cap is ${maxReadings}.`,
          `Project at most ${maxReadingsPerHost} rows per host and ${maxReadings} in total: this is a preview, not a quota database.`,
        ),
      )
    }
    const known = new Set(input.hosts.map(host => host.name))
    const configured = input.hosts.map(host => host.name).join(', ')
    const perHost = new Map<string, number>()
    const seen = new Map<string, string>()
    const accountHost = new Map<string, string>()

    for (const reading of input.readings) {
      for (const field of ['host', 'account', 'route'] as const) {
        if (!nonEmpty(reading[field])) {
          return yield* Effect.fail(invalid(`A reading has an empty ${field}.`, 'Every row names its host, account and route.'))
        }
      }
      if (!known.has(reading.host)) {
        return yield* Effect.fail(invalid(`Reading names host "${reading.host}", which is not in the config.`, `Configured hosts: ${configured}.`))
      }
      if (reading.route !== input.route) {
        return yield* Effect.fail(
          invalid(
            `Reading for host "${reading.host}" is on route "${reading.route}", not "${input.route}".`,
            `Project one route at a time: pass --route ${reading.route} to place on that route's accounts.`,
          ),
        )
      }
      if (!Number.isFinite(reading.remainingPercent) || reading.remainingPercent < 0 || reading.remainingPercent > 100) {
        return yield* Effect.fail(
          invalid(
            `Reading for host "${reading.host}" has remainingPercent ${reading.remainingPercent}.`,
            'Project the percentage accounts.list reports, a number between 0 and 100.',
          ),
        )
      }
      if (!Number.isSafeInteger(reading.checkedAt) || reading.checkedAt < 0) {
        return yield* Effect.fail(
          invalid(
            `Reading for host "${reading.host}" has checkedAt ${reading.checkedAt}.`,
            'Project the epoch milliseconds accounts.list reported when it read the quota.',
          ),
        )
      }
      if (reading.resetAt !== null && (!Number.isFinite(reading.resetAt) || reading.resetAt < reading.checkedAt)) {
        return yield* Effect.fail(
          invalid(
            `Reading for host "${reading.host}" resets at ${reading.resetAt}, before it was checked at ${reading.checkedAt}.`,
            'Project the reset the provider reports, in epoch milliseconds, or null when it reports none.',
          ),
        )
      }
      const counted = (perHost.get(reading.host) ?? 0) + 1
      if (counted > maxReadingsPerHost) {
        return yield* Effect.fail(
          invalid(
            `Host "${reading.host}" carries ${counted} readings; the cap is ${maxReadingsPerHost}.`,
            `Project at most ${maxReadingsPerHost} rows per host and ${maxReadings} in total.`,
          ),
        )
      }
      perHost.set(reading.host, counted)
      const key = `${reading.host}\u0000${reading.account}`
      if (seen.has(key)) {
        return yield* Effect.fail(
          invalid(
            `Two readings for host "${reading.host}" and account "${reading.account}".`,
            'Project one row per host and account: two rows cannot both be the evidence, and neither can be trusted over the other.',
          ),
        )
      }
      seen.set(key, reading.checkedAt.toString())
      const elsewhere = accountHost.get(reading.account)
      if (elsewhere !== undefined && elsewhere !== reading.host) {
        return yield* Effect.fail(
          invalid(
            `Account "${reading.account}" is recorded on both "${elsewhere}" and "${reading.host}".`,
            'An account backs one host: fix the projection, or the account moved and the older row is stale.',
          ),
        )
      }
      accountHost.set(reading.account, reading.host)
    }
    return input.readings
  })

const isFresh = (reading: QuotaReading, now: number) => reading.checkedAt <= now && now - reading.checkedAt <= freshnessMs

/**
 * Positive proof: fresh, some allowance left, not marked exhausted, and — when a reset is named — that reset has not
 * elapsed. A percentage that outlived its window is a number from before the window closed, not room now.
 */
const isPositive = (reading: QuotaReading, now: number) =>
  isFresh(reading, now) && !reading.exhausted && reading.remainingPercent > 0 && (reading.resetAt === null || reading.resetAt > now)

/** A future reset a spent reading names; the only thing that can promise an account comes back. */
const futureReset = (reading: QuotaReading, now: number) => {
  if (!isFresh(reading, now) || isPositive(reading, now)) return null
  return reading.resetAt !== null && reading.resetAt > now ? reading.resetAt : null
}

/**
 * Preview a quota-gated placement. The ordering is the plain placement's (most free room, then the larger cap, then config
 * order) with one extra gate: a host only takes a session while it holds an unclaimed positive account, and each account
 * is claimed once. Nothing is dispatched, so the same call can be repeated with no side effect.
 */
const placeWithQuota = (input: QuotaPlacementInput): Effect.Effect<QuotaPlacement, QuotaEvidenceInvalid> =>
  Effect.gen(function* () {
    const readings = yield* validateReadings(input)
    const counts = PlacementRules.readActiveCounts(input)
    const eligible = input.hosts.filter(host => input.role === undefined || (host.roles ?? []).includes(input.role))
    const need = Math.max(input.need, 0)
    const disk = input.freeDisk === undefined ? undefined : PlacementRules.diskIndex(input.freeDisk)
    const remaining = new Map(eligible.map(host => [host.name, PlacementRules.roomOf(host, counts)]))

    // Per host: the accounts this projection proves usable, best allowance first, and what a spent row promises.
    const available = new Map<string, Array<QuotaReading>>()
    const readyAt = new Map<string, number>()
    const fresh = new Map<string, number>()
    const spent = new Map<string, number>()
    for (const host of eligible) available.set(host.name, [])
    for (const reading of readings) {
      if (!available.has(reading.host)) continue
      if (isFresh(reading, input.now)) fresh.set(reading.host, (fresh.get(reading.host) ?? 0) + 1)
      if (isPositive(reading, input.now)) {
        available.get(reading.host)?.push(reading)
        continue
      }
      if (isFresh(reading, input.now)) spent.set(reading.host, (spent.get(reading.host) ?? 0) + 1)
      const reset = futureReset(reading, input.now)
      if (reset !== null && reset < (readyAt.get(reading.host) ?? Number.POSITIVE_INFINITY)) readyAt.set(reading.host, reset)
    }
    for (const accounts of available.values()) {
      accounts.sort((left, right) => {
        const byAllowance = right.remainingPercent - left.remainingPercent
        return byAllowance !== 0 ? byAllowance : left.account.localeCompare(right.account)
      })
    }

    const claimed = new Set<string>()
    const assignments: Array<QuotaAssignment> = []
    for (let index = 0; index < need; index += 1) {
      const candidate = eligible
        .filter(host => (remaining.get(host.name) ?? 0) > 0 && PlacementRules.hasDiskRoom(disk, host.name))
        .filter(host => (available.get(host.name) ?? []).some(reading => !claimed.has(reading.account)))
        .sort(PlacementRules.fillOrder(host => remaining.get(host.name) ?? 0))[0]
      if (candidate === undefined) break
      const account = (available.get(candidate.name) ?? []).find(reading => !claimed.has(reading.account))
      if (account === undefined) break
      claimed.add(account.account)
      assignments.push({ host: candidate.name, account: account.account })
      remaining.set(candidate.name, (remaining.get(candidate.name) ?? 0) - 1)
    }

    const unplaced = need - assignments.length
    if (unplaced === 0) {
      return {
        assignments,
        unplaced,
        unknown: counts.unknown,
        invalidCounts: counts.invalidCounts,
        accountReadyAt: null,
        blocked: null,
      }
    }

    const viable = eligible.filter(host => (remaining.get(host.name) ?? 0) > 0 && PlacementRules.hasDiskRoom(disk, host.name))
    if (viable.length === 0) {
      return { assignments, unplaced, unknown: counts.unknown, invalidCounts: counts.invalidCounts, accountReadyAt: null, blocked: 'capacity' as const }
    }
    // Every viable host has a fresh reading and none of them had a free account: they are spent, and the earliest reset
    // among them is the moment asking again can pay off. One host nobody read makes the whole answer unknown instead,
    // because "spent" is a claim about every remaining host.
    const known = viable.every(host => (fresh.get(host.name) ?? 0) > 0)
    if (!known) {
      return {
        assignments,
        unplaced,
        unknown: counts.unknown,
        invalidCounts: counts.invalidCounts,
        accountReadyAt: null,
        blocked: 'quota-unknown' as const,
      }
    }
    const resets = viable.map(host => readyAt.get(host.name)).filter((reset): reset is number => reset !== undefined)
    return {
      assignments,
      unplaced,
      unknown: counts.unknown,
      invalidCounts: counts.invalidCounts,
      accountReadyAt: resets.length === 0 ? null : Math.min(...resets),
      blocked: 'quota-exhausted' as const,
    }
  })

/**
 * `--active host=count`, read strictly: a count the parser cannot read is a count nobody measured, and coercing it to 0
 * would hand that host its whole cap. The caller gets a message and the fix instead.
 */
const parseActiveCounts = (raw: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const counts: Array<ActiveCount> = []
    for (const pair of raw) {
      const match = /^([^=]+)=(\d+)$/.exec(pair)
      if (match === null) {
        return yield* Effect.fail(
          invalid(`Invalid count "${pair}".`, 'Use --active host=count with a non-negative whole number, for example --active alpha=2.'),
        )
      }
      counts.push({ host: match[1] ?? '', active: Number(match[2]) })
    }
    return counts
  })

/** The schema, the decode and the preview, as one seam the CLI wires to `Stdio`. */
export const QuotaEvidence = {
  decode: decodeEvidence,
  freshnessMs,
  maxReadings,
  maxReadingsPerHost,
}

export { parseActiveCounts, placeWithQuota }
