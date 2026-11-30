import { Effect, FileSystem, Path, Schema } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

type Json = (typeof Schema.Json)['Type']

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

const isRecord = (value: Json): value is Readonly<Record<string, Json>> => typeof value === 'object' && value !== null && !globalThis.Array.isArray(value)

const recordOf = (value: Json, what: string): Readonly<Record<string, Json>> => {
  if (!isRecord(value)) throw new Error(`${what} is not one JSON object`)
  return value
}

/** The evidence file the journey wrote, read back: both directions moved, every gate true, every number present. */
const readEvidence = (text: string): ReadonlyArray<Readonly<Record<string, Json>>> => {
  const payload: Json = JSON.parse(text)
  const evidence = recordOf(payload, 'the evidence')
  const directions = evidence['directions']
  if (!globalThis.Array.isArray(directions) || directions.length !== 2)
    throw new Error(`the evidence names ${globalThis.Array.isArray(directions) ? directions.length : 'no'} direction(s), not both`)
  const rows = directions.map(direction => recordOf(direction, 'a direction'))
  for (const name of ['forward', 'reverse']) {
    const row = rows.find(candidate => candidate['direction'] === name)
    if (row === undefined) throw new Error(`the evidence has no ${name} direction`)
    if (row['verdict'] !== 'moved') throw new Error(`the ${name} move ended ${String(row['verdict'])}: ${JSON.stringify(row['reasons'] ?? [])}`)
    for (const measured of ['bytes', 'files', 'tookMs', 'checkpointAgeMs']) {
      const value = row[measured]
      if (typeof value !== 'number' || value < 0) throw new Error(`the ${name} row has no ${measured}`)
    }
  }
  const gates = recordOf(evidence['gates'] ?? null, 'the gates')
  const failed = Object.entries(gates)
    .filter(([, value]) => value !== true)
    .map(([name]) => name)
  if (failed.length > 0) throw new Error(`these gates did not hold: ${failed.join(', ')}`)
  return rows
}

/** One line per direction: where it went, what it moved and how long the move took, so the report carries the sample. */
const summaryOf = (rows: ReadonlyArray<Readonly<Record<string, Json>>>) =>
  rows
    .map(
      row =>
        `${String(row['direction'])}: ${String(row['from'])} → ${String(row['to'])}, ${String(row['files'])} files / ${String(row['bytes'])} B in ${String(row['tookMs'])} ms, checkpoint ${String(row['checkpointAgeMs'])} ms old`,
    )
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
      const rows = yield* Effect.try({
        try: () => readEvidence(written),
        catch: error =>
          new CheckFailure({
            message: `the evidence from ${path.relative(context.repoRoot, evidence)} does not prove the journey: ${error instanceof Error ? error.message : String(error)}`,
            hint: 'Read the file; the journey names the field it could not read, and the run above says what the machines did.',
            evidence: Checks.tail(written, '', 20),
          }),
      })
      return Checks.passed(
        `both directions moved on ${here} ↔ ${platform}, no budget gated: ${rows.length} directions, evidence in ${path.relative(context.repoRoot, evidence)}`,
        summaryOf(rows),
      )
    }),
}
