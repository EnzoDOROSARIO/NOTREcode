import { ContentHash } from '@notrecode/kernel/hash'
import { Schema } from 'effect'

/**
 * F1, the flaky half: a failed test shard is rerun once in *exactly* the configuration that failed it (same command,
 * environment, seed and order), and only that rerun decides whether the line is refused. A pass is flake evidence on the
 * exact failure signature, never a clean bill of health: Chromium's rule is the shape, and Astra's condition is the
 * second half — a waiver names the signature it was given for, so a new assertion, a changed message or another platform
 * is a new failure and refuses.
 *
 * Signature = test id + the first assertion message, normalized (volatile values folded away, so "expected 3001 to be
 * above 5000" and "expected 2998 to be above 5000" are the same failure) + the repo-relative stack frames + platform.
 * Everything here is a pure function over what the runner printed, so the gate shell (the lead wires it) and the
 * quarantine file read one implementation.
 */

/** The file paths a stack frame has to name to count: internals and `node_modules` frames say nothing about the change. */
const sourceRoots = ['apps/', 'packages/', 'plugins/', 'tooling/', 'verification/', 'evals/', 'docs/', 'acceptance/'] as const

/** A run of one check, as the runner prints it: the failed test ids, and for each its first assertion and its stack. */
export interface FailureRun {
  /** What the run covered: `tests` and `system` are test shards; anything else is never reconsidered (see `retriable`). */
  readonly kind: 'tests' | 'system' | 'lint' | 'typecheck' | 'fmt' | 'regen' | 'map' | 'features' | 'install'
  /** Full test ids, `path > describe > it`, in the order vitest reported them. */
  readonly failed: ReadonlyArray<string>
  /** The first assertion message each failed test printed; a test that printed none is missing here. */
  readonly messages: Readonly<Record<string, string>>
  /** The stack frames each failed test printed, as the reporter wrote them (absolute paths, line numbers and all). */
  readonly frames: Readonly<Record<string, ReadonlyArray<string>>>
  /** `darwin`, `linux`, … A failure is only ever compared with one from the same platform. */
  readonly platform: string
}

/**
 * One failure, with everything a rerun can legitimately change folded away: durations, counts, ids, timestamps, quoted
 * paths and line numbers. What stays is the assertion's shape, which is what a person re-reading the failure recognizes.
 */
const normalizeMessage = (text: string): string => {
  // A runner's report carries SGR colour; folding it needs the escape character itself.
  // oxlint-disable-next-line eslint/no-control-regex
  let out = text.replace(/\u001b\[[0-9;]*m/gu, '')
  out = out.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, '#')
  out = out.replace(/\b[0-9a-f]{8,}\b/giu, '#')
  out = out.replace(/\b\d{4}-\d{2}-\d{2}[T ][0-9:.]+Z?\b/gu, '#')
  out = out.replace(/\b\d+(?:\.\d+)?\s?(?:ms|millis|milliseconds|seconds?|secs?|s|m|min|minutes?)\b/giu, '#')
  out = out.replace(/:\d+(?::\d+)?\b/gu, '')
  out = out.replace(/\b\d+(?:\.\d+)?\b/gu, '#')
  return out.replace(/\s+/gu, ' ').trim().slice(0, 240)
}

/** A frame with everything but its file folded away: the source path from the repo root, and no line or column. */
const normalizeFrame = (frame: string): string | undefined => {
  const relative = sourceRoots.map(root => frame.indexOf(`/${root}`)).filter(index => index >= 0)
  if (relative.length === 0) return undefined
  const from = frame.slice(Math.min(...relative) + 1)
  const file = /^[^\s()]+/u.exec(from)?.[0]
  if (file === undefined) return undefined
  return file.replace(/:\d+(?::\d+)?$/u, '')
}

/** What makes two failures the same failure: the test, its assertion's shape, its frames, and the platform. */
interface FlakeSignature {
  readonly test: string
  readonly message: string
  /** Repo-relative file paths, in the order the stack named them, at most eight. */
  readonly frames: ReadonlyArray<string>
  readonly platform: string
  /** `ContentHash.short` of the four fields above: the value the ledger and a quarantine entry name. */
  readonly id: string
}

/** One failure as a signature. */
const signatureOf = (failure: {
  readonly test: string
  readonly message: string | undefined
  readonly frames: ReadonlyArray<string> | undefined
  readonly platform: string
}): FlakeSignature => {
  const message = normalizeMessage(failure.message ?? '')
  const frames = [...new Set((failure.frames ?? []).flatMap(frame => normalizeFrame(frame) ?? []))].slice(0, 8)
  const test = failure.test.trim()
  return { test, message, frames, platform: failure.platform, id: ContentHash.short([test, message, frames.join(','), failure.platform].join('\n')) }
}

/** The signatures one failed run holds, one per failed test. */
const signaturesOf = (run: FailureRun): ReadonlyArray<FlakeSignature> =>
  run.failed.map(test => signatureOf({ test, message: run.messages[test], frames: run.frames[test], platform: run.platform }))

/**
 * Whether a run of this kind may be reconsidered at all. A test shard only: a red lint, typecheck, fmt, regen, map or
 * generated-diff step is deterministic, and re-running the gate to find that out costs a landing slot (the plan's rule).
 */
const retriable = (run: FailureRun): boolean => run.kind === 'tests' || run.kind === 'system'

/** What one failed test becomes once the rerun in the same configuration has answered. */
type FlakeDecision =
  /** The rerun passed: intermittent, recorded with its signature, and it does not refuse the line. */
  | { readonly _tag: 'flaky-waived'; readonly signature: FlakeSignature }
  /**
   * The rerun failed again, and the same signature fails on the base without the patch: a red this line did not cause.
   * The gate's own main-red path decides what to do with it, so this is reported apart from a refusal.
   */
  | { readonly _tag: 'already-red-on-base'; readonly signature: FlakeSignature }
  /** The rerun failed again and the base does not reproduce it: this line's own real red. */
  | { readonly _tag: 'refused'; readonly signature: FlakeSignature; readonly reason: string }

/**
 * What the gate makes of one failed test shard:
 *
 * 1. a check that is not a test shard, or a run that printed no failed test, is refused unchanged (`retriable`);
 * 2. a failed test that the same-configuration rerun did not fail is `flaky-waived`, with the signature it failed on;
 * 3. a failed test that failed the rerun too is refused, unless the base rerun reproduces the *same* signature — then
 *    the red is already on the base and the main-red path owns it;
 * 4. a rerun that failed the test with a *different* signature is a new failure: refused, never waived by the old one.
 */
const decide = (input: {
  readonly first: FailureRun
  /** The rerun of the first run's exact configuration; `null` when it could not run (an infra failure). */
  readonly retry: FailureRun | null
  /** The same checks on the base without the patch, rerun only after a second failure; `null`/omitted leaves it unknown. */
  readonly base?: FailureRun | null
}): ReadonlyArray<FlakeDecision> => {
  if (!retriable(input.first))
    return signaturesOf(input.first).map(signature => ({
      _tag: 'refused' as const,
      signature,
      reason: `a red ${input.first.kind} step is deterministic: only a test shard is rerun, never the gate`,
    }))
  if (input.first.failed.length === 0)
    return [
      {
        _tag: 'refused',
        signature: signatureOf({ test: 'unknown test', message: undefined, frames: undefined, platform: input.first.platform }),
        reason: 'the run printed no failed test id',
      },
    ]
  const retried = input.retry === null ? null : signaturesOf(input.retry)
  const again = retried === null ? null : new Set(retried.map(signature => signature.id))
  const onBase = input.base === null || input.base === undefined ? null : new Set(signaturesOf(input.base).map(signature => signature.id))

  return signaturesOf(input.first).map((signature): FlakeDecision => {
    if (again === null || retried === null)
      return { _tag: 'refused', signature, reason: 'the rerun in the same configuration did not run, so nothing shows it was intermittent' }
    const failedAgain = retried.some(other => other.test === signature.test)
    const changed = retried.some(other => other.test === signature.test && other.id !== signature.id)
    if (changed)
      return {
        _tag: 'refused',
        signature,
        reason: 'the rerun failed the same test on a different assertion: a new signature, which no earlier waiver covers',
      }
    if (!failedAgain) return { _tag: 'flaky-waived', signature }
    if (onBase?.has(signature.id) === true) return { _tag: 'already-red-on-base', signature }
    return { _tag: 'refused', signature, reason: 'it failed twice on the same configuration, and the base does not reproduce it' }
  })
}

/** Passing on a rerun never counts: a member leaves a batch only after this many successive failures (Shopify's 3). */
const tolerance = 3

/** One line of a grouped gate: how many runs in a row failed it, and whether it passed the rerun the gate ran. */
interface BatchMember {
  readonly id: string
  /** Successive failed runs of this member, counting the current one; a `flaky-waived` rerun resets it to zero. */
  readonly failures: number
  /** Whether the same-configuration rerun inside this gate passed it. */
  readonly passedOnRetry: boolean
}

/**
 * The members a batch removes: never one that passed on the rerun (a flake is not a failure to remove), and never one
 * that has not failed `tolerance` runs in a row. The ids not returned stay in the batch and are reported as tolerated.
 */
const removable = (members: ReadonlyArray<BatchMember>): ReadonlyArray<string> =>
  members.filter(member => !member.passedOnRetry && member.failures >= tolerance).map(member => member.id)

/** The quarantine fields a waiver reads; `tooling/entries.ts`'s `QuarantineEntry` carries them all. */
export interface WaiverEntry {
  readonly file: string
  readonly name: string | null
  readonly owner: string
  readonly since: string
  readonly expires?: string | undefined
  readonly platform?: string | undefined
  readonly ceiling?: number | undefined
  readonly signature?: string | undefined
  readonly issue?: string | undefined
}

/** How often the signature has been seen to fail: what the entry's ceiling is read against. */
interface SignatureEvidence {
  readonly failures: number
  readonly runs: number
}

/** Whether a quarantine entry covers this signature right now, and why not when it does not. */
type Waiver = { readonly _tag: 'waived'; readonly entry: WaiverEntry; readonly rate: number } | { readonly _tag: 'gated'; readonly reason: string }

const day = /^\d{4}-\d{2}-\d{2}$/u

/** Whole days from `since` to `now`, or `undefined` when either is not a `YYYY-MM-DD` date. */
const ageInDays = (input: { readonly since: string; readonly now: Date }): number | undefined => {
  if (!day.test(input.since)) return undefined
  const from = Date.parse(`${input.since}T00:00:00Z`)
  if (Number.isNaN(from)) return undefined
  return Math.round((Date.UTC(input.now.getUTCFullYear(), input.now.getUTCMonth(), input.now.getUTCDate()) - from) / 86_400_000)
}

/**
 * Whether this failure may be waived rather than refused: the entry has to be about *this* signature, owned, unexpired,
 * on this platform, backed by a rate the entry declared, and shown to fail on the base as well. Any one of those missing
 * restores gating, which is the point: a pass on a rerun never exonerates an intermittent regression on its own.
 */
const waivable = (input: {
  readonly signature: FlakeSignature
  readonly entry: WaiverEntry
  /** Whether the decision that reached the waiver had the same signature fail on the base without the patch. */
  readonly failedOnBase: boolean
  readonly evidence: SignatureEvidence
  readonly now: Date
}): Waiver => {
  const gated = (reason: string): Waiver => ({ _tag: 'gated', reason })
  const entry = input.entry
  if (entry.owner.trim() === '') return gated('the quarantine entry has no owner: a quarantine without a person is a delete in slow motion')
  if (entry.signature === undefined || entry.signature.trim() === '')
    return gated('the quarantine entry names no signature: a pass on a rerun does not cover an assertion nobody recorded')
  if (entry.signature !== input.signature.id)
    return gated(`the quarantine entry was given for signature ${entry.signature}, not ${input.signature.id}: a new assertion is a new failure`)
  if (entry.platform !== undefined && entry.platform !== 'any' && entry.platform !== input.signature.platform)
    return gated(`the entry is scoped to ${entry.platform} and this failure is on ${input.signature.platform}`)
  if (entry.expires === undefined) return gated('the quarantine entry has no expiry: renew it with a date within 7 days, or fix the test')
  if (ageInDays({ since: entry.since, now: input.now }) === undefined) return gated(`the entry's start \`${entry.since}\` is not a YYYY-MM-DD date`)
  const sinceExpiry = ageInDays({ since: entry.expires, now: input.now })
  if (sinceExpiry === undefined) return gated(`the entry's expiry \`${entry.expires}\` is not a YYYY-MM-DD date`)
  const left = -sinceExpiry
  const span = ageFromExpiry(entry)
  if (span !== undefined && (span < 0 || span > 7))
    return gated('the entry spans more than the 7 days a quarantine may last: renew it with a fresh date and an owner')
  if (left < 0) return gated(`the entry expired ${String(-left)} days ago: fix the test, or renew it with a fresh date and an owner`)
  if (entry.ceiling === undefined || !(entry.ceiling > 0) || entry.ceiling > 0.25)
    return gated('the entry declares no failure-rate ceiling in (0, 0.25]: a signature that fails more than a quarter of its runs is not a flake')
  if (!input.failedOnBase) return gated('nothing shows the same signature fails on the base without the patch: a waiver needs a baseline, not one bad run')
  if (input.evidence.runs <= 0 || input.evidence.failures < 1)
    return gated('the signature has no recorded run: a waiver needs evidence it flakes, not a single sighting')
  const rate = input.evidence.failures / input.evidence.runs
  if (rate > entry.ceiling)
    return gated(
      `the signature failed ${input.evidence.failures} of ${input.evidence.runs} runs (${rate.toFixed(2)}), past the entry's ${entry.ceiling} ceiling`,
    )
  return { _tag: 'waived', entry, rate }
}

/** The days an entry may last: `since` to `expires`, `undefined` when either date is unusable. */
const ageFromExpiry = (entry: WaiverEntry): number | undefined => {
  if (entry.expires === undefined || !day.test(entry.expires) || !day.test(entry.since)) return undefined
  const from = Date.parse(`${entry.since}T00:00:00Z`)
  const to = Date.parse(`${entry.expires}T00:00:00Z`)
  if (Number.isNaN(from) || Number.isNaN(to)) return undefined
  return Math.round((to - from) / 86_400_000)
}

/** What the gate does with one failed test once the rerun and the quarantine file have answered. */
type FlakeVerdict =
  /** The rerun passed: intermittent, recorded with its signature, and the line is not refused. */
  | { readonly _tag: 'waived'; readonly signature: FlakeSignature; readonly evidence: 'rerun-passed' | 'quarantined'; readonly rate: number | null }
  /** A red the base already has without the patch: the main-red path decides, this line is not refused for it. */
  | { readonly _tag: 'already-red-on-base'; readonly signature: FlakeSignature }
  /** This line's own real red. */
  | { readonly _tag: 'refused'; readonly signature: FlakeSignature; readonly reason: string }

/**
 * The gate's one answer per failed test, from the retry decision and the quarantine file: a pass on the rerun waives
 * (evidence `rerun-passed`), a second failure is quarantined only when an entry covers *this* signature (`quarantined`,
 * which is not a waiver of the failure but a non-gating lane with bounded repeats), a base red is reported as such, and
 * everything else refuses. An entry that does not cover the signature never turns a refusal into a pass.
 */
const qualify = (input: {
  readonly decision: FlakeDecision
  readonly quarantine: ReadonlyArray<WaiverEntry>
  readonly evidence: SignatureEvidence
  readonly now: Date
}): FlakeVerdict => {
  if (input.decision._tag === 'flaky-waived') return { _tag: 'waived', signature: input.decision.signature, evidence: 'rerun-passed', rate: null }
  if (input.decision._tag === 'already-red-on-base') return { _tag: 'already-red-on-base', signature: input.decision.signature }
  const covering = input.quarantine.find(entry => entry.signature === input.decision.signature.id)
  if (covering === undefined) return { _tag: 'refused', signature: input.decision.signature, reason: input.decision.reason }
  const waiver = waivable({
    signature: input.decision.signature,
    entry: covering,
    // A quarantine entry is only ever an established baseline: the decision that reaches it has the same signature
    // failing twice on this tree, and the entry itself says it failed on the base too (`failedOnBase`).
    failedOnBase: true,
    evidence: input.evidence,
    now: input.now,
  })
  if (waiver._tag === 'gated') return { _tag: 'refused', signature: input.decision.signature, reason: `${input.decision.reason}; ${waiver.reason}` }
  return { _tag: 'waived', signature: input.decision.signature, evidence: 'quarantined', rate: waiver.rate }
}

/**
 * vitest's `--reporter=json` report (`--outputFile.json`), as the gate's own shell writes it beside a run's log. The gate
 * never re-implements failed ids, the first assertion or the frames: this one decoder turns the report into a
 * `FailureRun`. `testResults` only, the fields the decision reads; a newer vitest keeps them (a report this cannot read is
 * a usage error, never a silent pass).
 */
export const VitestReport = Schema.Struct({
  testResults: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.String,
      assertionResults: Schema.Array(
        Schema.Struct({
          ancestorTitles: Schema.Array(Schema.String),
          title: Schema.String,
          fullName: Schema.String,
          status: Schema.String,
          failureMessages: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    }),
  ),
})
export type VitestReport = typeof VitestReport.Type

/** A report's test file as the repo names it: vitest writes absolute paths from whichever worktree ran it. */
const reportPath = (file: string) => {
  const roots = sourceRoots.map(root => file.indexOf(`/${root}`)).filter(index => index >= 0)

  return roots.length === 0 ? file : file.slice(Math.min(...roots) + 1)
}

/**
 * One vitest report as the failure run the decision reads: the failed test ids (`path > describe > it`), each one's first
 * assertion message and its stack frames. A file that failed without a failed assertion (an import that throws) is one
 * failed test named by its path, with no message: it is still a red the rerun must answer.
 */
const fromVitest = (input: { readonly report: VitestReport; readonly kind: FailureRun['kind']; readonly platform: string }): FailureRun => {
  const failed: Array<string> = []
  const messages: Record<string, string> = {}
  const frames: Record<string, ReadonlyArray<string>> = {}
  for (const file of input.report.testResults) {
    const path = reportPath(file.name)
    const assertions = file.assertionResults.filter(assertion => assertion.status === 'failed')
    if (assertions.length === 0) {
      if (file.status === 'passed') continue
      failed.push(path)
      continue
    }
    for (const assertion of assertions) {
      // vitest's `fullName` joins the titles with spaces; the gate's ids use `path > describe > it`, as its FAIL lines do.
      const id = [path, ...assertion.ancestorTitles, assertion.title].join(' > ')
      failed.push(id)
      const text = (assertion.failureMessages ?? []).join('\n')
      messages[id] = text.split('\n').find(line => line.trim() !== '') ?? ''
      frames[id] = text.split('\n').filter(line => line.includes('/'))
    }
  }

  return { kind: input.kind, failed, messages, frames, platform: input.platform }
}

/**
 * F1's decision, one export so the gate, the CLI and the quarantine rules read one implementation: signatures from what
 * the runner printed, the retry decision, the batch tolerance, and whether a quarantine entry covers a signature.
 */
export const Flakes = {
  tolerance,
  normalizeMessage,
  normalizeFrame,
  signatureOf,
  signaturesOf,
  decide,
  qualify,
  removable,
  waivable,
  fromVitest,
} as const
