import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type CaseEvidence, EvidenceLine, FailureLoad } from '../failure-load.ts'

/**
 * Host pressure beside a red Vitest case. A failure that happens only under load names no owner otherwise: the case fails,
 * the machine looks idle a minute later, and nothing survives to compare. This proves the reporter records one bounded
 * JSON line per final failed case — a real scratch Vitest run, three files, one assertion failure, one timeout, one
 * passing test — and that the success path takes no sample.
 *
 * The parser cases run over a supplied `/proc` fixture instead of this machine: a busy laptop would make the assertions a
 * coin toss, so only the shapes are proven here (fractional quota, a malformed read, an unknown topology, a limiting
 * ancestor), never today's load.
 *
 * Two child runs plus one with `--reporter=default` on three-file fixtures: 120 s leaves room on a loaded machine, a
 * healthy run takes about 2 s.
 */
const timeout = 120_000

/** The kernel's shapes, as `/proc` prints them, so `sample` is provable without a busy machine. */
describe('host load sampling', () => {
  it('divides the 1 m load by the cgroup quota when it is fractional', () => {
    const load = FailureLoad.sample({
      loadavg: '1.00 0.00 0.00 1/100 4242',
      status: 'Name:\tnode\nCpus_allowed_list:\t0-7\n',
      selfCgroup: '0::/user.slice/session.scope\n',
      mountinfo: '30 1 0:26 / /sys/fs/cgroup rw,nosuid - cgroup2 cgroup2 rw\n',
      cpuMax: [{ dir: '/sys/fs/cgroup/user.slice/session.scope', text: '25000 100000\n' }],
    })
    assert.strictEqual(load.outcome, 'sampled')
    assert.strictEqual(load.load1m, 1)
    assert.strictEqual(load.quota, 0.25)
    assert.strictEqual(load.allowedCpus, 8)
    assert.strictEqual(load.cpus, 0.25)
    assert.strictEqual(load.normalized, 4)
  })

  it('takes the smallest quota on the ancestor chain, not the leaf alone', () => {
    const load = FailureLoad.sample({
      loadavg: '2.00 1.00 1.00 3/200 99',
      status: 'Cpus_allowed_list:\t0-15\n',
      selfCgroup: '0::/a/b\n',
      mountinfo: '30 1 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n',
      cpuMax: [
        { dir: '/sys/fs/cgroup/a/b', text: '200000 100000\n' },
        { dir: '/sys/fs/cgroup/a', text: '50000 100000\n' },
        { dir: '/sys/fs/cgroup', text: 'max 100000\n' },
      ],
    })
    assert.strictEqual(load.quota, 0.5)
    assert.strictEqual(load.allowedCpus, 16)
    assert.strictEqual(load.cpus, 0.5)
    assert.strictEqual(load.normalized, 4)
  })

  it('records raw load and a null ratio when the topology cannot be read', () => {
    const load = FailureLoad.sample({
      loadavg: '3.00 2.00 1.00 2/300 7',
      status: 'Name:\tnode\n',
      selfCgroup: '0::/\n',
      mountinfo: '30 1 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n',
      cpuMax: [{ dir: '/sys/fs/cgroup', text: 'max 100000\n' }],
    })
    assert.strictEqual(load.outcome, 'topology-unknown')
    assert.strictEqual(load.load1m, 3)
    assert.isNull(load.cpus)
    assert.isNull(load.normalized)
  })

  it('never invents a zero: an unreadable load average is null', () => {
    const load = FailureLoad.sample({
      loadavg: '',
      status: 'Cpus_allowed_list:\t0-3\n',
      selfCgroup: '0::/\n',
      mountinfo: '30 1 0:26 / /sys/fs/cgroup rw - cgroup2 cgroup2 rw\n',
      cpuMax: [{ dir: '/sys/fs/cgroup', text: 'garbage\n' }],
    })
    assert.strictEqual(load.outcome, 'unreadable')
    assert.isNull(load.load1m)
    assert.isNull(load.quota)
    assert.isNull(load.normalized)
  })

  it('reads nothing from a malformed cgroup v1 or non-v2 mount', () => {
    const load = FailureLoad.sample({
      loadavg: '0.50 0.25 0.25 1/100 1',
      status: 'Cpus_allowed_list:\t0\n',
      selfCgroup: '3:memory:/user.slice\n2:cpu:/user.slice\n',
      mountinfo: '30 1 0:26 / /sys/fs/cgroup/cpu rw - cgroup cgroup rw\n',
      cpuMax: [],
    })
    assert.strictEqual(load.outcome, 'topology-unknown')
    assert.strictEqual(load.load1m, 0.5)
    assert.strictEqual(load.allowedCpus, 1)
    assert.isNull(load.normalized)
  })

  it('names a timeout apart from another failure', () => {
    assert.strictEqual(FailureLoad.kind(['Test timed out in 50ms.']), 'timeout')
    assert.strictEqual(FailureLoad.kind(['expected 1 to be 2']), 'other')
    assert.strictEqual(FailureLoad.kind([]), 'unknown')
  })
})

/** The event lines a run wrote, decoded through the reporter's own contract. `{}` is the only shape it emits. */
const decodeEvidence = Schema.decodeUnknownOption(Schema.fromJsonString(EvidenceLine))

const evidence = (stderr: string): ReadonlyArray<typeof EvidenceLine.Type> =>
  stderr
    .split('\n')
    .filter(line => line.startsWith('{"event"'))
    .flatMap(line => {
      const decoded = decodeEvidence(line)
      return Option.isSome(decoded) ? [decoded.value] : []
    })

/** A failing case's own line, so a dropped record never stands in for one. */
const casesOf = (lines: ReadonlyArray<typeof EvidenceLine.Type>): ReadonlyArray<CaseEvidence> =>
  lines.filter((line): line is CaseEvidence => line.event === 'failed-case')

interface Run {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const exec = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd: string; readonly env: Record<string, string> }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd, env: input.env, extendEnv: true }))
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { exitCode: Number(exitCode), stdout, stderr } satisfies Run
    }),
  )

/**
 * Three files of a real Vitest project, rooted inside this checkout's `node_modules` so `vitest` and the reporter's own
 * imports resolve the way an ordinary run does: an assertion failure, a case that never settles and so times out, a
 * passing case that must take no sample, and `many.test.ts` for the cap.
 */
const manyFailures = 51

const redFile = [
  "import { expect, test } from 'vitest'",
  '',
  "test('an assertion that fails needs no load to fail', () => {",
  "  expect('fixture-actual-token').toBe('fixture-expected-token')",
  '})',
  '',
  "test('a red case that never settles times out', () => new Promise(() => {}), 50)",
  '',
  "test('a green case leaves no evidence', () => {",
  '  expect(1).toBe(1)',
  '})',
  '',
].join('\n')

const manyFile = [
  "import { expect, test } from 'vitest'",
  '',
  ...[...Array(manyFailures).keys()].flatMap(index => [`test('failure number ${String(index)}', () => {`, `  expect(${String(index)}).toBe(-1)`, '})', '']),
].join('\n')

/** The reporter the root config appends, reached the way a project config would: by path, as a default export. */
const configFile = (reporterPath: string) =>
  [
    `import FailureLoadReporter from '${reporterPath}'`,
    '',
    'export default {',
    '  test: {',
    "    reporters: ['default', new FailureLoadReporter()],",
    `    projects: [{ test: { name: 'load-fixture', include: ['*.test.ts'], testTimeout: 1_000, hookTimeout: 5_000 } }],`,
    '  },',
    '}',
    '',
  ].join('\n')

/** One scratch Vitest project in the checkout, with the one install of `vitest` the suite runs on. */
const fixture = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const install = path.resolve(import.meta.dirname, '../../..')
  const parent = path.join(install, 'node_modules')
  const root = yield* fs.makeTempDirectoryScoped({ directory: parent, prefix: '.load-fixture-' })
  const reporter = path.join(install, 'tooling/vitest/load-reporter.ts')
  yield* fs.writeFileString(path.join(root, 'vitest.config.ts'), configFile(path.relative(root, reporter)))
  yield* fs.writeFileString(path.join(root, 'red.test.ts'), redFile)
  yield* fs.writeFileString(path.join(root, 'many.test.ts'), manyFile)

  const vitest = path.join(install, 'node_modules/vitest/vitest.mjs')
  const run = (extra: ReadonlyArray<string>, env: Record<string, string>) =>
    exec({
      command: 'node',
      args: [vitest, 'run', '--root', root, '--config', path.join(root, 'vitest.config.ts'), '--no-color', ...extra],
      cwd: root,
      // The run is red on purpose: nothing here may opt the reporter out, and no colour code may sit in a JSON line.
      env: { NO_COLOR: '1', CI: '1', ...env },
    })
  return {
    root,
    install,
    red: () => run(['red.test.ts'], {}),
    many: () => run(['many.test.ts'], {}),
    plain: (file: string) => run(['--reporter', 'default', file], {}),
  }
})

describe('failure load evidence', () => {
  it.live(
    'a red case emits bounded host-load evidence and a green one emits nothing',
    () =>
      Effect.gen(function* () {
        const project = yield* fixture
        const result = yield* project.red()
        // The evidence rides beside a red run, never in place of it: exit status is Vitest's own.
        assert.notStrictEqual(result.exitCode, 0)
        const lines = evidence(result.stderr)
        const cases = casesOf(lines)
        assert.strictEqual(cases.length, 2, `one line per final failed case, not per suite or attempt: ${result.stderr}`)
        const assertion = cases.find(entry => !entry.test.includes('never settles'))
        const timedOut = cases.find(entry => entry.test.includes('never settles'))
        assert.isDefined(assertion)
        assert.isDefined(timedOut)
        assert.strictEqual(assertion.kind, 'other')
        assert.strictEqual(timedOut.kind, 'timeout')
        assert.strictEqual(assertion.file, 'red.test.ts')
        assert.strictEqual(assertion.project, 'load-fixture')
        // Bounded and repo-relative: no absolute path, no home directory, no assertion body in an event.
        assert.notInclude(JSON.stringify(lines), project.install)
        assert.notInclude(JSON.stringify(lines), 'fixture-actual-token')
        assert.notInclude(JSON.stringify(lines), 'fixture-expected-token')
        // A timestamp per event, epoch milliseconds, so two records from one run are comparable.
        for (const entry of cases) assert.isTrue(Number.isInteger(entry.at) && entry.at > 0)
        // A sample per failure, and never a zero standing in for "unknown".
        for (const entry of cases) {
          assert.isTrue(entry.load.load1m === null || entry.load.load1m > 0, JSON.stringify(entry.load))
          assert.isTrue(entry.load.normalized === null || entry.load.normalized > 0, JSON.stringify(entry.load))
        }
        if (process.platform === 'linux') assert.notStrictEqual(cases[0]?.load.outcome, 'unavailable')
        // The green case is not sampled: no event names it (the default reporter's code frame is its own output).
        assert.notInclude(cases.map(entry => entry.test).join('\n'), 'a green case leaves no evidence')
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'the first failures are recorded and the rest counted, in one line',
    () =>
      Effect.gen(function* () {
        const project = yield* fixture
        const result = yield* project.many()
        assert.notStrictEqual(result.exitCode, 0)
        const lines = evidence(result.stderr)
        assert.strictEqual(casesOf(lines).length, FailureLoad.cappedAt)
        const dropped = lines.find(line => line.event === 'failures-dropped')
        assert.isDefined(dropped)
        assert.strictEqual(dropped.event === 'failures-dropped' ? dropped.count : 0, manyFailures - FailureLoad.cappedAt)
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )

  it.live(
    'an explicit --reporter stays explicit and records nothing',
    () =>
      Effect.gen(function* () {
        const project = yield* fixture
        const result = yield* project.plain('red.test.ts')
        assert.notStrictEqual(result.exitCode, 0)
        assert.deepStrictEqual(evidence(result.stderr), [])
      }).pipe(Effect.provide(NodeServices.layer)),
    timeout,
  )
})
