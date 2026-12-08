import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Host } from '@maocode/host'
import { type Cause, Console, Effect, FileSystem, Option, Path, Queue, Ref, Result, Schedule, Schema, Stream } from 'effect'
import { ChildProcess, CommandLine } from 'effect/process'
import { servedBundle } from '../../web/test/served-app.ts'

/**
 * `mao serve` on a home that already serves, on the BUNDLE (AGENTS Toolchain 10): the same build prints
 * `already running at <url>` plus a one-use login link and exits 0, an older build is taken over as `mao serve restart`
 * does (handoff, drain, the link), `mao serve restart` prints a fresh link, `--no-takeover` keeps the refusal, and
 * `--open` calls the browser opener `BROWSER` names. A real server serves a scratch home on an ephemeral port, owned by
 * the test's stdin pipe so nothing outlives the test.
 *
 * The running build is what the home's `servers/served.json` records: this file edits that stamp to an older one, which
 * is exactly the comparison the next `mao serve` makes.
 */

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | import('effect').Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The record `mao serve` writes: the address, the pid that owns it, and (schema 3) the build that wrote it. */
const Record = Schema.Struct({
  schema: Schema.Number,
  pid: Schema.Int,
  url: Schema.String,
  build: Schema.optionalKey(Schema.String),
})

/** Waits on a fact another process makes true, reading it every 100 ms, for at most `within`. */
const eventually = <A>(fact: Effect.Effect<A>, done: (value: A) => boolean, what: string, within: `${number} seconds` = '60 seconds') =>
  fact.pipe(
    Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: done }),
    Effect.timeoutOption(within),
    Effect.flatMap(Option.match({ onNone: () => Effect.die(new Error(`timed out waiting for ${what}`)), onSome: Effect.succeed })),
  )

/** What a scratch installation keeps between its commands: the home, the project it serves from, and the bundle. */
const scratchHome = (bundle: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-serve-running-' })
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.makeDirectory(project, { recursive: true })
    const recordFile = path.join(home, 'servers', 'served.json')
    const readRecord = () =>
      Effect.gen(function* () {
        const text = yield* fs.readFileString(recordFile).pipe(Effect.option)
        if (Option.isNone(text)) return Option.none<typeof Record.Type>()
        return Schema.decodeUnknownOption(Schema.fromJsonString(Record))(text.value)
      })
    // Replaces the build stamp and every field it did not know: a record written from `readRecord`'s three keys is not one
    // `served.liveServer` can decode (it wants `startedAt`, `safe` and `safeHint` too), and `mao serve` then refuses to take
    // the home over as "held, with no recorded address yet" instead of reading an older build.
    const restampBuild = (build: string) =>
      Effect.gen(function* () {
        const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))(
          yield* fs.readFileString(recordFile),
        )
        yield* fs.writeFileString(recordFile, JSON.stringify({ ...document, build }))
      })
    return { root, home, project, bundle, recordFile, readRecord, restampBuild }
  })

type Dirs = Effect.Success<ReturnType<typeof scratchHome>>

/**
 * Waits until no process of `group` is left, `within` at most, answering whether it emptied. Reads the group, not a pid: an
 * orphaned `cat` keeps the shell this scope spawned alive, so a pid is not what says the pipeline ended.
 */
const groupEmpty = (options: { readonly group: number; readonly within: `${number} seconds` }) =>
  Host.pipe(
    Effect.flatMap(host =>
      Effect.map(host.isGroupAlive(options.group), alive => !alive).pipe(
        Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: empty => empty }),
        Effect.timeoutOption(options.within),
        Effect.map(Option.isSome),
      ),
    ),
  )

/**
 * Ends the pipeline `startOwned` started and proves nothing of it survives: the owner pipe is closed (the server and any
 * successor it spawned see EOF), the group gets 15 s to empty, then SIGTERM and SIGKILL, and a group that outlives all
 * that fails the case instead of leaking a `mao serve` the next run has to find by hand.
 */
const endOwned = (options: { readonly group: number; readonly owner: Queue.Queue<Uint8Array, Cause.Done> }) =>
  Effect.gen(function* () {
    const host = yield* Host
    yield* Queue.end(options.owner)
    if (yield* groupEmpty({ group: options.group, within: '15 seconds' })) return
    yield* host.signalGroup({ pid: options.group, signal: 'SIGTERM' }).pipe(Effect.ignore)
    if (yield* groupEmpty({ group: options.group, within: '5 seconds' })) return
    yield* host.signalGroup({ pid: options.group, signal: 'SIGKILL' }).pipe(Effect.ignore)
    if (yield* groupEmpty({ group: options.group, within: '5 seconds' })) return
    return yield* Effect.die(
      new Error(
        `the \`mao serve\` process group ${String(options.group)} outlived its test scope (SIGTERM and SIGKILL sent): find it with \`ps -o pid,ppid,pgid,command -g ${String(options.group)}\` and stop its pids by number`,
      ),
    )
  })

/**
 * `mao serve` from the bundle, staying up behind the test owner pipe (`MAOCODE_TEST_OWNER_PIPE`): its address, its
 * outputs so far, and the way to end it by closing the pipe. `cat` holds the pipe's other end so a child of this server
 * (a successor) inherits a live one instead of an EOF: the spawner closes the pipe it fed the server the moment that
 * server exits, and the successor would read an EOF the owner never sent. The pipeline runs `detached`, in its own
 * process group, so the scope can end every member of it and not only the shell Effect spawned.
 */
const startOwned = (options: { readonly dirs: Dirs; readonly args: ReadonlyArray<string>; readonly env?: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const host = yield* Host
    const owner = yield* Queue.unbounded<Uint8Array, Cause.Done>()
    const command = Result.getOrThrow(CommandLine.join([host.execPath, options.dirs.bundle, ...options.args], { format: 'posix' }))
    const child = yield* ChildProcess.make(`cat | ${command}`, {
      shell: '/bin/sh',
      cwd: options.dirs.project,
      env: {
        HOME: options.dirs.home,
        MAOCODE_HOME: options.dirs.home,
        MAOCODE_OPEN: '0',
        MAOCODE_SHARED_SERVER: 'off',
        MAOCODE_TEST_OWNER_PIPE: '1',
        ...options.env,
      },
      extendEnv: true,
      detached: true,
      stdin: { stream: Stream.fromQueue(owner), endOnDone: true },
    })
    const group = Number(child.pid)
    yield* Effect.addFinalizer(() => endOwned({ group, owner }))
    const stdout = yield* Ref.make('')
    const stderr = yield* Ref.make('')
    yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.runForEach(text => Ref.update(stdout, all => all + text)),
      Effect.forkScoped,
    )
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.runForEach(text => Ref.update(stderr, all => all + text)),
      Effect.forkScoped,
    )
    const printed = yield* Ref.get(stdout).pipe(
      Effect.repeat({ schedule: Schedule.spaced('100 millis'), until: text => text.split('\n').some(line => line.startsWith('http://')) }),
      Effect.timeoutOption('120 seconds'),
    )
    if (Option.isNone(printed)) {
      // Bounded: a server that died before printing leaves `cat` holding the pipeline, so the shell never exits and waiting
      // on `exitCode` would sit here until the case's own timeout instead of naming the server's own error.
      const code = yield* child.exitCode.pipe(Effect.map(Number), Effect.timeoutOption('10 seconds'))
      return yield* Effect.die(
        new Error(
          `mao serve printed no address: exit ${Option.match(code, { onNone: () => 'never (the shell outlived its server)', onSome: value => String(value) })}\nstdout:\n${yield* Ref.get(stdout)}\nstderr:\n${yield* Ref.get(stderr)}`,
        ),
      )
    }
    const url = printed.value.split('\n').find(line => line.startsWith('http://')) ?? ''
    assert.notStrictEqual(url, '', `mao serve printed no address:\n${yield* Ref.get(stdout)}\n${yield* Ref.get(stderr)}`)
    return { child, url, text: () => Ref.get(stdout), errors: () => Ref.get(stderr), closeOwnerPipe: Queue.end(owner) }
  })

/** `mao <args>` from the bundle against the scratch home: its exit code and both outputs. */
const mao = (options: { readonly dirs: Dirs; readonly args: ReadonlyArray<string>; readonly env?: Readonly<Record<string, string>> }) =>
  Effect.gen(function* () {
    const host = yield* Host
    const child = yield* ChildProcess.make(host.execPath, [options.dirs.bundle, ...options.args], {
      cwd: options.dirs.project,
      env: {
        HOME: options.dirs.home,
        MAOCODE_HOME: options.dirs.home,
        MAOCODE_OPEN: '0',
        MAOCODE_SHARED_SERVER: 'off',
        ...options.env,
      },
      extendEnv: true,
      stdin: 'ignore',
    })
    const [stdout, stderr, code] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
      { concurrency: 'unbounded' },
    )
    return { code: Number(code), stdout, stderr }
  })

describe('mao serve on a home that already serves', () => {
  live(
    'same build: the address and a one-use link, exit 0; --no-takeover refuses; --open calls the opener; restart prints a link; an older build is taken over',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const host = yield* Host
        const bundle = path.join(yield* servedBundle, 'mao.mjs')
        const dirs = yield* scratchHome(bundle)
        const first = yield* startOwned({ dirs, args: ['serve', '--port', '0'] })
        const record = Option.getOrThrow(yield* eventually(dirs.readRecord(), Option.isSome, 'the running server to record its address'))
        assert.strictEqual(record.url.replace(/\/$/u, ''), first.url, 'the record names the address it bound')

        // 1. Same build: the command works — the running address, a one-use link minted by that server, exit 0.
        yield* Console.log('serve-running: step 1, same build')
        const same = yield* mao({ dirs, args: ['serve', '--port', '0'] }).pipe(Effect.timeout('120 seconds'))
        assert.strictEqual(same.code, 0, `a second \`mao serve\` on the same build exits 0: ${same.stderr}`)
        assert.include(same.stdout, `already running at ${first.url}`)
        const sameLink = /web UI: (\S+#login=\S+)/u.exec(same.stdout)?.[1] ?? ''
        assert.notStrictEqual(sameLink, '', `the already-running line carries a login link: ${same.stdout}`)
        assert.isTrue(yield* host.isAlive(record.pid), 'the running server was never touched')
        assert.strictEqual(Option.getOrThrow(yield* dirs.readRecord()).pid, record.pid)

        // 2. --no-takeover keeps today's refusal.
        yield* Console.log('serve-running: step 2, --no-takeover')
        const refused = yield* mao({ dirs, args: ['serve', '--port', '0', '--no-takeover'] }).pipe(Effect.timeout('120 seconds'))
        assert.strictEqual(refused.code, 1, 'with --no-takeover a second server is an error again')
        assert.include(refused.stderr, 'two servers on one home would run its triggers and schedules twice')
        assert.include(refused.stderr, first.url)

        // 3. --open runs the opener BROWSER names, with the link it printed.
        yield* Console.log('serve-running: step 3, --open')
        const opened = path.join(dirs.root, 'opened')
        const opener = path.join(dirs.root, 'opener.sh')
        yield* fs.writeFileString(opener, `#!/bin/sh\nprintf '%s' "$1" > '${opened}'\n`)
        yield* fs.chmod(opener, 0o755)
        const withOpen = yield* mao({ dirs, args: ['serve', '--port', '0', '--open'], env: { BROWSER: opener, MAOCODE_OPEN: '1' } }).pipe(
          Effect.timeout('120 seconds'),
        )
        assert.strictEqual(withOpen.code, 0, `--open still exits 0: ${withOpen.stderr}`)
        assert.isTrue(yield* fs.exists(opened), 'the injected opener ran')
        assert.match(yield* fs.readFileString(opened), /#login=\S+/u, 'the browser was handed a one-use login link')

        // 4. `mao serve restart` prints the way in too (the owner could not find the web UI line after a restart). Its
        //    readiness wait is `server.restartReadyMs`, so a loaded host may take longer than the 2-minute default; the
        //    proof waits on the successor's own ready line in `serve.log`, not on that timeout.
        yield* Console.log('serve-running: step 4, restart')
        const configured = yield* mao({ dirs, args: ['config', 'set', 'server.restartReadyMs', '300000'] }).pipe(Effect.timeout('120 seconds'))
        assert.strictEqual(configured.code, 0, `mao config set server.restartReadyMs: ${configured.stderr}`)
        const logFile = path.join(dirs.home, 'logs', 'serve.log')
        const beforeRestartLog = yield* fs.readFileString(logFile).pipe(Effect.option)
        const logOffset = Option.isSome(beforeRestartLog) ? beforeRestartLog.value.length : 0
        const restarted = yield* mao({ dirs, args: ['serve', 'restart'] }).pipe(Effect.timeout('360 seconds'))
        assert.strictEqual(restarted.code, 0, `mao serve restart: ${restarted.stderr}`)
        assert.include(restarted.stdout, `restarted ${first.url}`)
        assert.match(restarted.stdout, /web UI: \S+#login=\S+/u, 'the restart prints a fresh one-use link')
        yield* eventually(
          fs.readFileString(logFile).pipe(Effect.orElseSucceed(() => '')),
          text => text.slice(logOffset).includes(first.url),
          'the successor ready line in serve.log',
          '120 seconds',
        )
        const afterRestart = Option.getOrThrow(
          yield* eventually(
            dirs.readRecord(),
            found => Option.match(found, { onNone: () => false, onSome: next => next.pid !== record.pid }),
            'the restart successor to record itself',
            '60 seconds',
          ),
        )
        assert.isTrue(yield* host.isAlive(afterRestart.pid), 'the restarted build serves')

        // 5. An older build is taken over exactly like `mao serve restart`: the port changes hands, the old one drains, and
        //    the successor prints its own link. The running build is what the record says, so this rewrites the stamp; a
        //    fixed old stamp keeps the test off the wall clock (`mjuohs00` is 2026-01-01 in base36).
        yield* Console.log('serve-running: step 5, takeover')
        const current = Option.getOrThrow(yield* dirs.readRecord())
        yield* dirs.restampBuild('mjuohs00-0badc0de')
        const successor = yield* startOwned({ dirs, args: ['serve'] })
        yield* Console.log(`serve-running: step 5a successor up at ${successor.url}`)
        assert.strictEqual(successor.url, first.url, 'the successor serves the address it took over')
        const taken = Option.getOrThrow(
          yield* eventually(
            dirs.readRecord(),
            found => Option.match(found, { onNone: () => false, onSome: next => next.pid !== current.pid }),
            'the successor to record itself',
            '30 seconds',
          ),
        )
        yield* Console.log(`serve-running: step 5b recorded pid ${String(taken.pid)}`)
        // The record flips before the takeover prints its way in (`served.record` runs before `announce`), so both lines are
        // waited for instead of read the moment the record names the new pid.
        yield* eventually(
          successor.errors(),
          text => text.includes(`took ${first.url} over from pid ${String(current.pid)} (an older build)`),
          'the takeover to say which server it replaced',
          '60 seconds',
        )
        yield* eventually(successor.text(), text => /web UI: \S+#login=\S+/u.test(text), 'the takeover to print its one-use link', '60 seconds')
        // The replaced server finished its runs and exited; the successor goes when its owner pipe closes.
        yield* eventually(host.isAlive(current.pid), alive => !alive, 'the replaced server to drain and exit', '30 seconds')
        yield* Console.log('serve-running: step 5c replaced server exited')
        yield* successor.closeOwnerPipe
        yield* first.closeOwnerPipe
        yield* eventually(host.isAlive(taken.pid), alive => !alive, 'the successor to exit with its owner pipe', '30 seconds')
        yield* Console.log('serve-running: step 5d done')
      }),
    // A cold bundle build on a loaded host (the run's shared bundle, built once per `vitest` run) plus five bundle
    // commands and one restart: the served proofs' budget, with room for the build.
    900_000,
  )
})
