import { Effect, FileSystem, Path, Schema } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * HH14: the cross-machine journeys, both directions. `acceptance/test/machine-handoff.system.test.ts` holds the journey:
 * it moves a dirty JJ workspace, a parked approval and a restartable server off one machine and back, and it refuses a
 * case-sensitive to case-insensitive collision without touching the source. This check is what makes it run for real —
 * it needs a second machine, so it probes the host, runs the file with the host's own address and node, and requires the
 * evidence the run wrote to name both directions as moved.
 *
 * The gate is opt-in and stays so: a pair of hosts on one platform is refused rather than substituted
 * (`acceptance/test/machine-handoff.system.test.ts` states the same rule), because what it exists for is the case and
 * path semantics of a real Mac ↔ Linux pair. `plans/17-verification-debt.md` row HH1 records what is left when nobody
 * has such a host to hand, and the run's numbers are samples, not budgets: nothing here gates a duration or a size.
 */

const sshOptions = ['-4', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8']

/**
 * One direction of the move, as `acceptance/test/machine-handoff.system.test.ts` records it: where it went, what it
 * moved and how long it took. The four numbers are the sample the report keeps, so a row that lost one does not decode.
 */
const HandoffDirection = Schema.Struct({
  direction: Schema.String,
  from: Schema.String,
  to: Schema.String,
  verdict: Schema.String,
  bytes: Schema.Number.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  files: Schema.Number.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  tookMs: Schema.Number.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  checkpointAgeMs: Schema.Number.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Why a move that did not commit did not: carried into the failure, never read as a verdict of its own. */
  reasons: Schema.optionalKey(Schema.Array(Schema.String)),
})

/** The evidence file the journey wrote, decoded once, here: both directions, and the gates that held. */
const HandoffEvidence = Schema.Struct({
  directions: Schema.Array(HandoffDirection),
  gates: Schema.Record(Schema.String, Schema.Json),
})

type HandoffDirection = typeof HandoffDirection.Type

/** What the file proves but does not say: the journey's own verdict, as the check reports it and the reader fixes it. */
const unproven = (message: string) =>
  new CheckFailure({
    message,
    hint: 'Read the evidence file the run wrote: the journey names what it could not do, and the run log above says what the machines did.',
  })

/**
 * The evidence file, read back and decoded: both directions moved, every gate true, every number present. A file that
 * does not decode is a `CheckFailure` naming the file and the field, never a defect: this check exists to explain a real
 * run, so an evidence record that drifted from the journey must say which field drifted.
 */
export const readEvidence = (options: { readonly text: string; readonly where: string }): Effect.Effect<ReadonlyArray<HandoffDirection>, CheckFailure> =>
  Effect.gen(function* () {
    const evidence = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(HandoffEvidence))(options.text).pipe(
      Effect.mapError(
        error =>
          new CheckFailure({
            message: `the evidence in ${options.where} does not decode: ${error.message}`,
            hint: 'That file is what the journey wrote: a field it does not match is a drift in acceptance/test/machine-handoff.system.test.ts, not in the move.',
            evidence: Checks.tail(options.text, '', 20),
          }),
      ),
    )
    if (evidence.directions.length !== 2) return yield* unproven(`the evidence names ${evidence.directions.length} direction(s), not both`)
    for (const name of ['forward', 'reverse'] as const) {
      const row = evidence.directions.find(candidate => candidate.direction === name)
      if (row === undefined) return yield* unproven(`the evidence has no ${name} direction`)
      if (row.verdict !== 'moved') return yield* unproven(`the ${name} move ended ${row.verdict}: ${JSON.stringify(row.reasons ?? [])}`)
    }
    const failed = Object.entries(evidence.gates)
      .filter(([, value]) => value !== true)
      .map(([name]) => name)
    if (failed.length > 0) return yield* unproven(`these gates did not hold: ${failed.join(', ')}`)
    return evidence.directions
  })

/** One line per direction: where it went, what it moved and how long the move took, so the report carries the sample. */
const summaryOf = (rows: ReadonlyArray<HandoffDirection>) =>
  rows
    .map(row => `${row.direction}: ${row.from} → ${row.to}, ${row.files} files / ${row.bytes} B in ${row.tookMs} ms, checkpoint ${row.checkpointAgeMs} ms old`)
    .join('\n')

export const machineHandoff: Check = {
  id: 'fleet/machine-handoff',
  title: 'A planned move carries a dirty workspace, a parked approval and both cursors from one machine to another and back',
  cost: 'machine',
  ledger: 'HH1',
  slow: true,
  requires: {
    env: ['MAOCODE_HANDOFF_TARGET'],
    binaries: ['ssh', 'scp', 'pnpm', 'jj', 'git'],
    note: 'MAOCODE_HANDOFF_TARGET=user@host on the other platform (Darwin ↔ Linux, key in the ssh agent, Node 22+ and jj there), and the move operations of the handoff orders on this build',
  },
  run: context =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const target = context.env['MAOCODE_HANDOFF_TARGET'] ?? ''
      if (target === '')
        return Checks.skipped(
          'no second machine: set MAOCODE_HANDOFF_TARGET=user@host (the other platform) and rerun; the row HH1 of plans/17 holds the debt until one is to hand',
        )

      // What the host is, in its own words: the platform decides whether this gate may run at all, and the address it
      // reaches this machine at is the one a worker has to dial back to.
      const probe = yield* Commands.run({
        command: context.env['MAOCODE_SSH_PATH'] ?? '/usr/bin/ssh',
        args: [
          ...sshOptions,
          target,
          'printf "platform=%s\\nclient=%s\\n" "$(uname -s)" "$SSH_CLIENT"; for node in "$HOME"/.local/share/fnm/node-versions/v2[2-9]*/installation/bin/node "$(command -v node)"; do [ -x "$node" ] && printf "node=%s\\n" "$node"; done; command -v jj >/dev/null && printf "jj=%s\\n" "$(jj --version)"',
        ],
        timeoutMs: 30_000,
      })
      yield* Checks.requireThat(
        probe.exitCode === 0,
        `${target} did not answer over ssh without a prompt (exit ${probe.exitCode})`,
        Checks.tail(probe.stdout, probe.stderr),
      )
      const line = (name: string) =>
        probe.stdout
          .split('\n')
          .find(candidate => candidate.startsWith(`${name}=`))
          ?.slice(name.length + 1) ?? ''
      const platform = line('platform')
      const callbackHost = context.env['MAOCODE_HANDOFF_CALLBACK_HOST'] ?? line('client').split(' ')[0] ?? ''
      const node = context.env['MAOCODE_HANDOFF_NODE'] ?? line('node')
      const here = context.platform === 'darwin' ? 'Darwin' : context.platform === 'linux' ? 'Linux' : context.platform
      if (platform === here)
        return Checks.skipped(
          `${target} runs ${platform} too: a move needs two platforms, and two hosts of one platform prove nothing about the case and path semantics this gate is for`,
        )
      if (node === '') return Checks.skipped(`${target} has no Node 22+: the worker cannot start there (install it, or name it with MAOCODE_HANDOFF_NODE)`)
      if (line('jj') === '') return Checks.skipped(`${target} has no jj: its restored workspace cannot be read back, which is the proof this gate needs`)

      // The run's own directory: the journey writes the bytes, the phase times and the checkpoint age there, and the
      // owner commits the file with the change (the pattern `checks/startup.ts` set for a measured run).
      const stamp = yield* Effect.sync(() => new Date().toISOString().replace(/[:.]/gu, '-'))
      const evidence = path.join(context.repoRoot, 'verification', 'artifacts', 'machine-handoff', `handoff-${stamp}.json`)
      const result = yield* Commands.run({
        command: 'pnpm',
        args: ['exec', 'vitest', 'run', 'acceptance/test/machine-handoff.system.test.ts'],
        cwd: context.repoRoot,
        env: { MAOCODE_HANDOFF_TARGET: target, MAOCODE_HANDOFF_CALLBACK_HOST: callbackHost, MAOCODE_HANDOFF_NODE: node, MAOCODE_HANDOFF_EVIDENCE: evidence },
        timeoutMs: 900_000,
      })
      yield* Checks.requireThat(result.exitCode === 0, `the handoff journey exited ${result.exitCode}`, Checks.tail(result.stdout, result.stderr))
      yield* Checks.requireThat(
        /\b2 passed\b/u.test(result.stdout),
        'the run did not report both the gate rules and the journey passing',
        Checks.quote(result.stdout, 12),
      )
      const written = yield* fs.readFileString(evidence).pipe(
        Effect.mapError(
          () =>
            new CheckFailure({
              message: `the journey exited 0 but wrote no evidence to ${path.relative(context.repoRoot, evidence)}`,
              hint: 'That file is the proof: without it the run returned early (no MAOCODE_HANDOFF_TARGET reached the test process). Rerun the check with the target set.',
            }),
        ),
      )
      const rows = yield* readEvidence({ text: written, where: path.relative(context.repoRoot, evidence) })
      return Checks.passed(
        `both directions moved on ${here} ↔ ${platform}, no budget gated: ${rows.length} directions, evidence in ${path.relative(context.repoRoot, evidence)}`,
        summaryOf(rows),
      )
    }),
}
