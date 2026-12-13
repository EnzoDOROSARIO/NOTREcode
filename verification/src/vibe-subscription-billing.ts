import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'

/**
 * VISION 9.14: which Mistral bucket one consented Vibe subscription turn bills. The measurement needs the owner — one
 * paid turn under an already signed-in isolated Vibe profile, two reads of the same organization's billing, minutes
 * apart — so this module holds the part that can be checked without spending anything: what a receipt of that
 * procedure has to contain before it counts as a measurement.
 *
 * The procedure ([verification/bench/vibe-billing/README.md](../bench/vibe-billing/README.md)) drives one short text-only turn
 * through notrecode's already shipped forced-OIDC path (`notre -p 'Reply only OK; do not use tools' --agent vibe`), and
 * reads both buckets from `accounts.quota` or the official console before and after. `readMistralBilling`
 * (`plugins/ai-accounts/src/mistral-billing.ts`) is what names the two windows: `api-credit` and `vibe-studio`. The read
 * may use a separate explicit API account; the Vibe process never inherits it, and nothing here reads a key.
 *
 * A pass says one narrow thing: over a window the owner kept quiet, with the same reset identifiers on both reads, the
 * Vibe & Studio counter moved by more than the API credit meter's own resolution while API credit did not move at all.
 * Everything weaker is `inconclusive` — an unavailable bucket, a move rounded to zero, another spend in the window, a
 * counter still lagging past the declared deadline, a reset — because a meter that cannot see a move must not be read as
 * a zero. Only a contradiction (a paid turn nobody approved, a turn that was not text-only, two different accounts, a
 * counter going backwards, a moved API credit, a wrong alias) is `failed`.
 *
 * Amounts are recorded as deltas and precisions, never as account identifiers, balances, limits or tokens: the receipt
 * is meant to be quoted in a report.
 */

/** The alias the measurement pins: the cheapest model the CLI offers, so one turn costs the least the meter can resolve. */
const RequiredAlias = 'deepseek-v4-1-flash-1017'

/** Anything the receipt may not carry: a user, an organization, a balance, a limit or a token is refused, not redacted.
 * A redactor that misses one shape would leak it into a report people copy around. */
const identityShaped: ReadonlyArray<RegExp> = [
  // An e-mail.
  /[\w.+-]+@[\w-]+\.[\w.]+/u,
  // An organization or account identifier: the endpoint's own ids are UUIDs.
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/iu,
  // A bearer header or an ID token.
  /\bBearer\s/iu,
  /\beyJ[\w-]{8,}/u,
  // A provider key.
  /\b(?:sk|vibe)[-_][A-Za-z0-9]{8,}/u,
  // A field that would hold account-, balance- or credential-shaped data instead of a percentage.
  /"(?:account|accountId|organization|organizationId|orgId|email|user|workspace|balance|limit|initialBudget|initial_budget|currency|token|apiKey|key)"\s*:/iu,
]

const Percent = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
const Step = Schema.Finite.check(Schema.isGreaterThan(0))
const Seconds = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

/** One bucket as one read reported it. `step` is declared once per bucket in `precision`, not here. */
const Bucket = Schema.Struct({
  /** The read offered this bucket. `false` is the console-only fallback, and it leaves the bucket unmeasured. */
  available: Schema.Boolean,
  /** The raw percentage the console's bars use. */
  usedPercent: Percent,
  /** The reset identifier both reads must agree on: a change means the window restarted and `used` started over. */
  resetAt: Schema.NullOr(Schema.String),
})

/** One read of both buckets, taken from the same account and organization. */
const Sample = Schema.Struct({
  /** When the read was taken (ISO 8601), so a lagging counter can be told from a still one. */
  at: Schema.String,
  apiCredit: Bucket,
  vibeStudio: Bucket,
})

export const VibeBillingReceipt = Schema.Struct({
  /** The provider CLI that ran, so the proof names the build it holds for (`vibe --version`). */
  cli: Schema.Struct({ version: Schema.NonEmptyString }),
  /** The model alias the isolated profile selected: the measurement only means something for one named model. */
  alias: Schema.NonEmptyString,
  /** The owner's spend consent for this one turn, and that it was text-only (no tools, no files, no sub-agents). */
  consent: Schema.Struct({ ownerApproved: Schema.Boolean, textOnly: Schema.Boolean }),
  /** The turn between the two reads: it ran, it finished, and it started after the first read. */
  turn: Schema.Union([
    Schema.Struct({ ran: Schema.Literal(false) }),
    Schema.Struct({ ran: Schema.Literal(true), completed: Schema.Boolean, fresh: Schema.Boolean }),
  ]),
  /** What was measured, and how honestly it was isolated. */
  source: Schema.Struct({
    /** Both reads came from the same account and organization: two accounts' counters cannot be subtracted. */
    sameAccount: Schema.Boolean,
    /** Nothing else could have spent in the window (no other agent, no other CLI, no other person on the org). */
    quiet: Schema.Boolean,
    /** `accounts.quota` (the CLI's own reading) or the official console, when the CLI's result is rounded or absent. */
    measuredVia: Schema.Literals(['accounts.quota', 'console']),
    /** How long after the turn a counter may still be catching up before a still counter is lag, not evidence. */
    deadlineSeconds: Step,
    /** How long after the turn the second read was taken. */
    lagSeconds: Seconds,
  }),
  /** The observed resolution of each bucket, in percentage points: the smallest step a read can show. */
  precision: Schema.Struct({ apiCreditPercent: Step, vibeStudioPercent: Step }),
  /** The read before the turn, then the read after it. Two samples per bucket, wider windows first. */
  before: Sample,
  after: Sample,
})

export type VibeBillingReceipt = typeof VibeBillingReceipt.Type

/** One line of the measurement: whether the receipt proves which bucket the turn billed, why, and — whenever it did not
 * pass — what the owner does next. */
export interface VibeBillingVerdict {
  readonly status: 'passed' | 'inconclusive' | 'failed'
  readonly detail: string
  readonly hint?: string
}

const passed = (detail: string): VibeBillingVerdict => ({ status: 'passed', detail })

const inconclusive = (detail: string, hint: string): VibeBillingVerdict => ({ status: 'inconclusive', detail, hint })

const failed = (detail: string, hint: string): VibeBillingVerdict => ({ status: 'failed', detail, hint })

/** The deltas, snapped to nine decimals: the endpoint reports eleven significant digits, and binary subtraction of two
 * of those leaves noise in the last places that must not read as a move. */
const snap = (value: number): number => Math.round(value * 1e9) / 1e9

const percent = (value: number): string => `${value.toFixed(6)} pp`

/** One bucket's two samples, judged in the order that keeps a contradiction ahead of a missing piece of evidence. */
export class VibeBilling {
  /** What the owner copies into a file before the procedure, so a half-filled receipt still decodes. */
  static readonly receiptTemplate: string = JSON.stringify(
    {
      cli: { version: '3.1.5' },
      alias: RequiredAlias,
      consent: { ownerApproved: false, textOnly: true },
      turn: { ran: false },
      source: { sameAccount: false, quiet: false, measuredVia: 'accounts.quota', deadlineSeconds: 300, lagSeconds: 0 },
      precision: { apiCreditPercent: 0.000032, vibeStudioPercent: 0.000032 },
      before: {
        at: '2026-11-30T21:00:00Z',
        apiCredit: { available: false, usedPercent: 0, resetAt: null },
        vibeStudio: { available: false, usedPercent: 0, resetAt: null },
      },
      after: {
        at: '2026-11-30T21:01:00Z',
        apiCredit: { available: false, usedPercent: 0, resetAt: null },
        vibeStudio: { available: false, usedPercent: 0, resetAt: null },
      },
    },
    null,
    2,
  )

  /** The parse every caller uses: one JSON document, decoded once, so a stray log line is never a receipt. */
  static readonly receipt = Schema.decodeUnknownOption(Schema.fromJsonString(VibeBillingReceipt))

  /** The text of a receipt, as the file holds it: the identity scan runs on the raw text, because a field the schema
   * ignores is exactly where a copied balance or organization id would sit. */
  static proof(text: string): VibeBillingVerdict {
    if (identityShaped.some(pattern => pattern.test(text)))
      return failed(
        'the receipt carries something identity-shaped (an account, an organization, a balance, a limit or a token), not a delta',
        'delete the value and record the two percentages and their precision instead; the receipt holds versions, booleans, percentages and deltas only.',
      )
    const decoded = VibeBilling.receipt(text)
    if (decoded._tag === 'None')
      return inconclusive(
        'the text is not a Vibe billing receipt',
        'start from the template (`node verification/src/vibe-subscription-billing.ts`) and fill each field from what the two reads printed.',
      )
    return VibeBilling.verdict(decoded.value)
  }

  /** A decoded receipt, judged: the contradictions first, then the evidence still missing, then the pass. */
  static verdict(receipt: VibeBillingReceipt): VibeBillingVerdict {
    const { after, before, consent, precision, source, turn } = receipt
    if (!consent.ownerApproved)
      return failed(
        'a paid Vibe turn is recorded without the owner approving that spend',
        'ask the owner for one turn of spend approval first (one short text-only prompt), then record consent.ownerApproved: true.',
      )
    if (!consent.textOnly)
      return failed(
        'the measured turn was not text-only, so tool calls or sub-agents could explain the growth',
        "rerun one prompt that cannot call tools (`notre -p 'Reply only OK; do not use tools' --agent vibe`) and record consent.textOnly: true.",
      )
    if (!turn.ran)
      return inconclusive(
        'no turn ran between the two reads, so the window holds no Vibe spend to attribute',
        'run the one consented turn between the reads, then record turn: { "ran": true, "completed": true, "fresh": true }.',
      )
    if (!turn.completed)
      return inconclusive(
        'the turn never finished, so a counter that looks still may simply be waiting for it',
        'let the turn finish (stop it only to abandon the measurement), then read the buckets again and record turn.completed: true.',
      )
    if (!turn.fresh)
      return inconclusive(
        'the turn started before the first read, so part of its spend is already in the first sample',
        'take the first read, then start the turn, then take the second read, and record turn.fresh: true.',
      )
    if (!source.sameAccount)
      return failed(
        'the two reads did not come from the same account and organization, so one counter cannot be subtracted from the other',
        'read both samples from one account (the same `notre accounts quota --json` account, or one console organization) and record source.sameAccount: true.',
      )
    if (!before.apiCredit.available)
      return inconclusive(
        'the first read did not offer the API credit bucket, so the bucket that must stay still was never sampled',
        'read API credit from an explicit api-kind account (`notre accounts quota --json`) or from the console, then record before.apiCredit.available: true.',
      )
    if (!after.apiCredit.available)
      return inconclusive(
        'the second read did not offer the API credit bucket, so the bucket that must stay still was never sampled',
        'read API credit from an explicit api-kind account (`notre accounts quota --json`) or from the console, then record after.apiCredit.available: true.',
      )
    if (!before.vibeStudio.available)
      return inconclusive(
        'the first read did not offer the Vibe & Studio bucket, so the bucket that must move was never sampled',
        'read Vibe & Studio from the console when the CLI does not offer it, then record before.vibeStudio.available: true.',
      )
    if (!after.vibeStudio.available)
      return inconclusive(
        'the second read did not offer the Vibe & Studio bucket, so the bucket that must move was never sampled',
        'read Vibe & Studio from the console when the CLI does not offer it, then record after.vibeStudio.available: true.',
      )
    const missingReset: ReadonlyArray<string> = [
      ...(before.apiCredit.resetAt == null || after.apiCredit.resetAt == null ? ['API credit'] : []),
      ...(before.vibeStudio.resetAt == null || after.vibeStudio.resetAt == null ? ['Vibe & Studio'] : []),
    ]
    if (missingReset.length > 0)
      return inconclusive(
        `the read named no reset window for ${missingReset.join(' and ')}, so a reset between the two samples cannot be ruled out`,
        'record the reset date the reader or the console shows (reset_at) on both samples; a missing window is not evidence of a still one.',
      )
    if (before.apiCredit.resetAt !== after.apiCredit.resetAt)
      return inconclusive(
        `the API credit window reset between the two reads (${String(before.apiCredit.resetAt)} → ${String(after.apiCredit.resetAt)}), so its counter started over`,
        'take both reads inside one reset window, so both reads name the same reset date.',
      )
    if (before.vibeStudio.resetAt !== after.vibeStudio.resetAt)
      return inconclusive(
        `the Vibe & Studio window reset between the two reads (${String(before.vibeStudio.resetAt)} → ${String(after.vibeStudio.resetAt)}), so its counter started over`,
        'take both reads inside one reset window, so both reads name the same reset date.',
      )
    if (after.apiCredit.usedPercent < before.apiCredit.usedPercent)
      return failed(
        `the API credit counter went backwards (${percent(before.apiCredit.usedPercent)} → ${percent(after.apiCredit.usedPercent)}) inside one reset window`,
        're-read both buckets: a counter that decreases without a reset means one of the two samples came from another window or another account.',
      )
    if (after.vibeStudio.usedPercent < before.vibeStudio.usedPercent)
      return failed(
        `the Vibe & Studio counter went backwards (${percent(before.vibeStudio.usedPercent)} → ${percent(after.vibeStudio.usedPercent)}) inside one reset window`,
        're-read both buckets: a counter that decreases without a reset means one of the two samples came from another window or another account.',
      )
    const apiDelta = snap(after.apiCredit.usedPercent - before.apiCredit.usedPercent)
    const vibeDelta = snap(after.vibeStudio.usedPercent - before.vibeStudio.usedPercent)
    if (apiDelta > 0)
      return failed(
        `API credit moved by ${percent(apiDelta)} while Vibe & Studio moved by ${percent(vibeDelta)}: the turn billed the api bucket`,
        'nothing to fix in the checker: an api-billed Vibe turn is the contradiction the measurement was looking for. Record it as the answer and name the credential the spawn resolved.',
      )
    if (source.lagSeconds > source.deadlineSeconds)
      return inconclusive(
        `the second read came ${source.lagSeconds} s after the turn, past the declared ${source.deadlineSeconds} s deadline, so a counter that has not moved yet proves nothing`,
        `read both buckets again within ${source.deadlineSeconds} s of a new turn, or raise the deadline with the reason (billing lag is not a measurement).`,
      )
    if (vibeDelta <= 0)
      return inconclusive(
        'neither counter moved: the Vibe & Studio growth is rounded to zero at this precision, so the reads cannot see one turn',
        `read the Vibe & Studio counter at finer resolution (or compare the official console counters, which show ${percent(precision.vibeStudioPercent)} steps), or measure a longer text-only turn.`,
      )
    if (precision.apiCreditPercent > vibeDelta)
      return inconclusive(
        `the API credit meter resolves ${percent(precision.apiCreditPercent)}, coarser than the ${percent(vibeDelta)} Vibe & Studio showed, so an api-billed turn could hide in its rounding`,
        'set precision.apiCreditPercent to the resolution the reader actually offers (the console percentage step), or find a reading finer than the observed move.',
      )
    if (!source.quiet)
      return inconclusive(
        'other spend could explain the growth of the Vibe & Studio counter, so the move is not quiet',
        'measure again in a quiet window: nothing else on the account or organization, then record source.quiet: true.',
      )
    if (receipt.alias !== RequiredAlias)
      return failed(
        `the profile selected the alias ${receipt.alias}, not the measured ${RequiredAlias}, so this is a turn of another model`,
        `select ${RequiredAlias} in the isolated Vibe profile before the turn, then measure again; a different alias spends a different amount.`,
      )
    return passed(
      `one consented text-only Vibe ${receipt.cli.version} turn on ${receipt.alias} moved Vibe & Studio by ${percent(vibeDelta)} and left API credit unchanged at ${percent(precision.apiCreditPercent)} resolution, in one ${String(after.vibeStudio.resetAt)} reset window on the same quiet account`,
    )
  }
}

/**
 * `node verification/src/vibe-subscription-billing.ts` prints the template; `… <receipt.json>` prints the verdict and
 * exits 1 unless the receipt passed, so a report can quote one line.
 */
if (import.meta.main) {
  const program = Effect.gen(function* () {
    const stdio = yield* Stdio.Stdio
    const [file] = yield* stdio.args
    if (file === undefined) {
      yield* Console.log(VibeBilling.receiptTemplate)
      return
    }
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(path.resolve(file))
    const verdict = VibeBilling.proof(text)
    yield* Console.log(`${verdict.status}: ${verdict.detail}`)
    if (verdict.hint !== undefined) yield* Console.log(`→ ${verdict.hint}`)
    if (verdict.status !== 'passed') process.exitCode = 1
  }).pipe(
    Effect.catch(error => {
      process.exitCode = 2
      return Console.error(
        `vibe-subscription-billing: could not read the receipt (${error instanceof Error ? error.message : String(error)}). Pass the path of the JSON receipt, or no argument to print the template.`,
      )
    }),
  )
  NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
}
