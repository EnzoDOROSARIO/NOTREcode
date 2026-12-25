import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host, ProcessStanding } from '@notrecode/host'
import { servedBundle } from '@notrecode/cli-testing/served'
import { Effect, FileSystem, Option, Path, Schedule, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'

/**
 * The whole path of a server typed in a lowered shell, on the bundle and on a scratch `HOME` whose `.notrecode` is the
 * default home, the one place the refusal applies: refused before anything is written, started with
 * `--allow-low-priority`, shown by `notre serve status` and `notre doctor`, never replaced without the flag, and still able
 * to hand over to its own successor. A machine that keeps every `node` in its idle class (the `ananicy` service) refuses nothing: there
 * the server starts and the message names the machine's rule. Real processes, because the kernel alone keeps a niceness.
 */

const Record = Schema.fromJsonString(Schema.Struct({ pid: Schema.Int, url: Schema.String }))
const Status = Schema.fromJsonString(Schema.Struct({ _tag: Schema.String, pid: Schema.Int, niceness: Schema.Int, idleClass: Schema.Boolean }))
const Report = Schema.fromJsonString(
  Schema.Struct({ findings: Schema.Array(Schema.Struct({ check: Schema.String, status: Schema.String, hint: Schema.NullOr(Schema.String) })) }),
)

const scenario = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const bundle = path.join(yield* servedBundle, 'notre.mjs')
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-serve-priority-' })
  const home = path.join(root, '.notrecode')
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })
  const own = (yield* host.niceness(host.pid)) ?? 0
  /** What a program run through `nice -n 10` by this test runs at; `nice` ends at 20 on a Mac, at 19 on Linux. */
  const lowered = Math.min(host.platform === 'darwin' ? 20 : 19, own + 10)

  const spawn = (args: ReadonlyArray<string>) =>
    ChildProcess.make('nice', ['-n', '10', host.execPath, bundle, ...args], {
      cwd: project,
      env: { HOME: root, NOTRECODE_HOME: home, NOTRECODE_OPEN: '0', NOTRECODE_SHARED_SERVER: 'off' },
      extendEnv: true,
      stdin: 'ignore',
    })
  const notre = Effect.fn('lowered notre')(function* (args: ReadonlyArray<string>) {
    const child = yield* spawn(args)
    const [stdout, stderr, code] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
      { concurrency: 'unbounded' },
    )

    return { code: Number(code), stdout, stderr }
  }, Effect.scoped)
  const recordFile = path.join(home, 'servers', 'served.json')
  const recorded = fs.readFileString(recordFile).pipe(Effect.flatMap(Schema.decodeUnknownEffect(Record)), Effect.option)
  /** Waits for another process to record a server other than `previous`. */
  const nextRecord = (previous: number | undefined) =>
    recorded.pipe(
      Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: found => Option.isSome(found) && found.value.pid !== previous }),
      Effect.timeout('120 seconds'),
      Effect.map(Option.getOrThrow),
    )
  // Whichever server the home records at the end is this test's to stop.
  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const last = yield* recorded
      if (Option.isNone(last)) return
      yield* host.signal({ pid: last.value.pid, signal: 'SIGTERM' }).pipe(Effect.ignore)
      yield* host
        .isAlive(last.value.pid)
        .pipe(Effect.repeat({ schedule: Schedule.spaced('100 millis'), while: alive => alive }), Effect.timeoutOption('30 seconds'))
    }),
  )

  if ((yield* ProcessStanding.of(host.pid)).idleClass) {
    const started = yield* spawn(['serve', '--port', '0'])
    yield* started.stdout.pipe(Stream.runDrain, Effect.forkScoped)
    const said = yield* started.stderr.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(text => text.includes('warning: this server')),
      Stream.runHead,
    )
    assert.include(Option.getOrThrow(said), 'take `node` out of that rule')
    const serving = yield* nextRecord(undefined)
    const shown = yield* notre(['serve', 'status', '--json'])
    assert.deepInclude(Schema.decodeUnknownSync(Status)(shown.stdout), { _tag: 'Serving', pid: serving.pid, idleClass: true })

    return
  }

  const refused = yield* notre(['serve', '--port', '0'])
  assert.strictEqual(refused.code, 1, `a lowered shell is refused: ${refused.stdout}`)
  assert.include(refused.stderr, `nice ${String(lowered)}`)
  assert.include(refused.stderr, 'notre serve --restart')
  assert.include(refused.stderr, '--allow-low-priority')
  assert.isFalse(yield* fs.exists(recordFile), 'nothing was started or recorded')

  const server = yield* spawn(['serve', '--port', '0', '--allow-low-priority'])
  yield* server.stdout.pipe(Stream.runDrain, Effect.forkScoped)
  yield* server.stderr.pipe(Stream.runDrain, Effect.forkScoped)
  const first = yield* nextRecord(undefined)

  const again = yield* notre(['serve', '--restart'])
  assert.strictEqual(again.code, 1, 'a restart typed in a lowered shell is refused as well')
  assert.strictEqual(Option.getOrThrow(yield* recorded).pid, first.pid, 'the refused restart left the server alone')

  const status = yield* notre(['serve', 'status', '--json'])
  assert.deepInclude(Schema.decodeUnknownSync(Status)(status.stdout), { _tag: 'Serving', pid: first.pid, niceness: lowered })
  const doctor = yield* notre(['doctor', '--json'])
  const finding = Schema.decodeUnknownSync(Report)(doctor.stdout).findings.find(each => each.check === 'server')
  assert.strictEqual(finding?.status, 'warn')
  assert.include(finding?.hint ?? '', 'notre serve --restart')

  // The next server is started as `--successor`, the way every restart by itself starts it: lowered and unasked, it warns.
  const restarted = yield* notre(['serve', '--restart', '--allow-low-priority'])
  assert.strictEqual(restarted.code, 0, `a lowered server hands over to its successor: ${restarted.stderr}`)
  const second = yield* nextRecord(first.pid)
  assert.strictEqual(second.url, first.url)
  assert.strictEqual(yield* host.niceness(second.pid), lowered)
  assert.include(yield* fs.readFileString(path.join(home, 'logs', 'serve.log')), 'warning: this server runs at a lowered priority')
})

describe('notre serve typed in a lowered shell', () => {
  it.live(
    'is refused on the default home, starts when asked to, and keeps restarting by itself',
    () => scenario.pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie),
    // A cold bundle build, two server boots and six bundle commands on a loaded host.
    600_000,
  )
})
