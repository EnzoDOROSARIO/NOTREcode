import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Option, Runtime, Schema, Stdio } from 'effect'
import { type FailureRun, Flakes, VitestReport } from './flake-signature.ts'

/**
 * `node plugins/integration-queue/src/flake-decision-main.ts decide --first <run.json|vitest-report.json> [--retry …] [--base …]
 * --quarantine <quarantine.json> [--kind tests|system] [--platform darwin|linux] [--failures N --runs N] [--now YYYY-MM-DD]`
 *
 * F1's decision, as one call the gate shell makes after a test shard failed (the shell owns the retry command itself; this
 * owns what the answer means). It reads what the runner printed — the failed test ids, their first assertion and frames,
 * either this tool's run shape or vitest's own `--reporter=json` report (the gate writes that one) — and answers per test:
 *
 *   waived-rerun   <id> <signature> <test>   the same configuration passed it: intermittent, recorded, not refused
 *   waived-quarantine <id> <signature> <test> a covering entry with an owner, an expiry, this platform and a rate inside
 *                                             its ceiling: a non-gating lane with bounded repeats
 *   already-red-on-base <test>               the base reproduces the signature: the main-red path decides
 *   refused <test>: <reason>                 this line's own real red
 *
 * Exit 0 when nothing refuses, 1 when a test refuses (the gate's refusal), 64 on a command line it cannot read.
 */

/** A command line this tool cannot read, or a JSON file it cannot decode: exit 64, as the shell's usage errors. */
class DecisionUsage extends Schema.TaggedError<DecisionUsage>()('DecisionUsage', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 64
}

/** The gate's refusal: exit 1, its answer already printed above. */
class DecisionRefused extends Schema.TaggedError<DecisionRefused>()('DecisionRefused', { hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const usageHint =
  'usage: flake-decision-main.ts decide --first <run.json|vitest-report.json> --quarantine <quarantine.json> [--retry <run.json>] [--base <run.json>] [--kind tests|system] [--platform darwin|linux] [--failures N --runs N] [--now YYYY-MM-DD]'

const FailureRunJson = Schema.Struct({
  kind: Schema.Literals(['tests', 'system', 'lint', 'typecheck', 'fmt', 'regen', 'map', 'features', 'install']),
  failed: Schema.Array(Schema.String),
  messages: Schema.Record(Schema.String, Schema.String),
  frames: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  platform: Schema.String,
})

const QuarantineJson = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      file: Schema.String,
      name: Schema.NullOr(Schema.String),
      owner: Schema.String,
      since: Schema.String,
      expires: Schema.optionalKey(Schema.String),
      platform: Schema.optionalKey(Schema.String),
      ceiling: Schema.optionalKey(Schema.Number),
      signature: Schema.optionalKey(Schema.String),
      issue: Schema.optionalKey(Schema.String),
    }),
  ),
})

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(`--${name}`)
  return index === -1 ? undefined : args[index + 1]
}

const numberFlag = (args: ReadonlyArray<string>, name: string) => {
  const raw = flag(args, name)
  if (raw === undefined) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

const dateFlag = (args: ReadonlyArray<string>, name: string) => {
  const raw = flag(args, name)
  if (raw === undefined) return new Date()
  const parsed = new Date(`${raw}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? undefined : parsed
}

/** `--first`/`--retry`/`--base` name either this tool's run shape or vitest's own JSON report (`--reporter=json`). */
const readRun = (fs: FileSystem.FileSystem, file: string, kind: FailureRun['kind'], platform: string | undefined) =>
  Effect.flatMap(fs.readFileString(file), text =>
    Effect.gen(function* () {
      const run = Schema.decodeUnknownOption(Schema.fromJsonString(FailureRunJson))(text)
      if (Option.isSome(run)) return run.value
      const report = Schema.decodeUnknownOption(Schema.fromJsonString(VitestReport))(text)
      // A vitest report names no platform, and a signature is only ever compared with one from the same platform: the
      // gate shell passes its own (`uname -s`), so the tool never reads the process global.
      if (Option.isSome(report) && platform !== undefined) return Flakes.fromVitest({ report: report.value, kind, platform })
      if (Option.isSome(report)) return yield* new DecisionUsage({ message: `${file}: a vitest report needs --platform (darwin, linux, …)`, hint: usageHint })

      return yield* new DecisionUsage({ message: `${file}: not a failure run nor a vitest report`, hint: usageHint })
    }),
  )

/** Exported so a test runs it in its own process (`callProgram`), without a Node start per call. */
export const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const args = yield* (yield* Stdio.Stdio).args
  const command = args[0]
  const first = flag(args, 'first')
  const quarantineFile = flag(args, 'quarantine')
  if (command !== 'decide' || first === undefined || quarantineFile === undefined)
    return yield* new DecisionUsage({ message: `usage: flake-decision-main.ts ${command ?? ''} …`, hint: usageHint })

  const retry = flag(args, 'retry')
  const base = flag(args, 'base')
  const platform = flag(args, 'platform')
  // The gate knows which test shard failed (`tests` or `system`); a run shape carries its own kind, a vitest report does not.
  const requestedKind = flag(args, 'kind') ?? 'tests'
  const kind = requestedKind === 'system' ? 'system' : requestedKind === 'tests' ? 'tests' : undefined
  if (kind === undefined) return yield* new DecisionUsage({ message: `--kind ${requestedKind} is not a test shard (tests or system)`, hint: usageHint })
  const now = dateFlag(args, 'now')
  if (now === undefined) return yield* new DecisionUsage({ message: '--now is not a YYYY-MM-DD date', hint: usageHint })

  const firstRun = yield* readRun(fs, first, kind, platform)
  const decisions = Flakes.decide({
    first: firstRun,
    retry: retry === undefined ? null : yield* readRun(fs, retry, kind, platform),
    base: base === undefined ? null : yield* readRun(fs, base, kind, platform),
  })
  const quarantine = yield* Effect.flatMap(fs.readFileString(quarantineFile), text =>
    Schema.decodeUnknownEffect(Schema.fromJsonString(QuarantineJson))(text).pipe(
      Effect.mapError(error => new DecisionUsage({ message: `${quarantineFile}: not a quarantine file (${error.message})`, hint: usageHint })),
      Effect.map(decoded => decoded.entries),
    ),
  )
  const evidence = { failures: numberFlag(args, 'failures') ?? 1, runs: numberFlag(args, 'runs') ?? 1 }
  const verdicts = decisions.map(decision => ({ decision, verdict: Flakes.qualify({ decision, quarantine, evidence, now }) }))
  const refused = verdicts.some(entry => entry.verdict._tag === 'refused')
  const lines = verdicts.map(({ verdict }) => {
    if (verdict._tag === 'waived')
      return `${verdict.evidence === 'rerun-passed' ? 'waived-rerun' : 'waived-quarantine'} ${verdict.signature.id} ${verdict.signature.test}`
    if (verdict._tag === 'already-red-on-base') return `already-red-on-base ${verdict.signature.test}`
    return `refused ${verdict.signature.test}: ${verdict.reason}`
  })
  yield* Console.log([...lines, refused ? 'verdict=refused' : 'verdict=waived'].join('\n'))
  if (refused) yield* Effect.fail(new DecisionRefused({ hint: 'the line is refused: a test failed twice in the same configuration' }))
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
