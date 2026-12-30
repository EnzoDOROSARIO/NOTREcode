// Splits one "Run in terminal" press (`terminal.run`) on a scratch NOTREcode server into its parts, in epoch ms:
// press → supervisor up (when a supervisor starts) → shell started → answer → first output → prompt seen →
// `BENCH-RAN` printed. It also records a `terminal.list` trip, a `runtime.info` trip, a prompt check, one `node` start,
// one bundle start and one login shell start per round, and prints the load average each round. A bench, not a test: it
// never asserts on time.
//
//   node verification/bench/terminal-press/main.ts [--rounds 5] [--label <text>] [--burners 0] [--bundle <path to notre.mjs>]
//
// Without `--bundle` it builds one with `node apps/cli/build.ts --no-binaries --out-dir <scratch>`. Everything lives in
// a scratch home and a scratch person folder, both removed with the process. Never point it at the live installation.
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Host, layerNode, ParsedCommand, testOwnerEnv } from '@notrecode/host'
import { connect } from '@notrecode/sdk'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'
import { Clock, Console, Deferred, Duration, Effect, Fiber, FileSystem, Layer, Option, Path, Ref, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { supervisorControl } from '../../../plugins/processes/src/control.ts'
import { processPaths, Registration } from '../../../plugins/processes/src/protocol.ts'
import { Terminal, TerminalEvent } from '../../../plugins/terminal/src/contracts.ts'
import { foregroundOf, readsKeys } from '../../../plugins/terminal/src/foreground.ts'

interface Options {
  readonly rounds: number
  readonly label: string
  readonly burners: number
  readonly bundle: string | undefined
}

const parseOptions = (args: ReadonlyArray<string>): Options | undefined => {
  const at = (flag: string) => {
    const index = args.indexOf(flag)
    return index === -1 ? undefined : args[index + 1]
  }
  const count = (flag: string, fallback: number, minimum: number) => {
    const raw = at(flag)
    if (raw === undefined) return fallback
    const parsed = Number(raw)
    return Number.isInteger(parsed) && parsed >= minimum ? parsed : undefined
  }
  const rounds = count('--rounds', 5, 1)
  const burners = count('--burners', 0, 0)
  if (rounds === undefined || burners === undefined) return undefined
  return { rounds, label: at('--label') ?? '', burners, bundle: at('--bundle') }
}

const usage = 'usage: node verification/bench/terminal-press/main.ts [--rounds 5] [--label <text>] [--burners 0] [--bundle <path to notre.mjs>]'

type ExistingCaseName = 'running' | 'stopped' | 'other build' | 'after an update'
type NewCaseName = 'button reached first' | 'server started after an update'
type CaseName = ExistingCaseName | NewCaseName

const cases: ReadonlyArray<CaseName> = ['running', 'stopped', 'other build', 'after an update', 'button reached first', 'server started after an update']

const serverStartRoundsOf = (rounds: number) => Math.min(rounds, 3)

const slugOf = (caseName: CaseName) => caseName.replaceAll(' ', '-')

const medianOf = (values: ReadonlyArray<number>): number => {
  const sorted = values.toSorted((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length === 0) return Number.NaN
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? Number.NaN)
}

const round1 = (value: number) => Math.round(value * 10) / 10

const printNumber = (value: number) => (Number.isInteger(value) ? String(value) : String(round1(value)))

const formatTable = (headers: ReadonlyArray<string>, rows: ReadonlyArray<ReadonlyArray<string>>): string => {
  const widths = headers.map((header, column) => Math.max(header.length, ...rows.map(row => (row[column] ?? '').length)))
  const line = (cells: ReadonlyArray<string>) =>
    cells.map((cell, column) => (column === 0 ? cell.padEnd(widths[column] ?? cell.length) : cell.padStart(widths[column] ?? cell.length))).join('  ')
  return [line(headers), line(headers.map((_, column) => '-'.repeat(widths[column] ?? 0))), ...rows.map(row => line(row))].join('\n')
}

interface PressTimings {
  readonly caseName: CaseName
  readonly round: number
  readonly key: string
  readonly press: number
  readonly supervisorUp: number | null
  readonly shell: number
  readonly answer: number
  readonly firstOutput: number
  readonly promptSeen: number
  readonly ran: number
  readonly prepareStarted?: number
  readonly serverReady?: number
  readonly replaced?: number
}

interface Singles {
  readonly listTrip: number
  readonly listTripSamples: ReadonlyArray<number>
  readonly pageTrip: number
  readonly pageTripSamples: ReadonlyArray<number>
  readonly promptCheck: number
  readonly node: number
  readonly bundle: number
  readonly shellFiles: number
}

interface AfterUpdateCache {
  readonly existedBefore: boolean
  readonly existsAfter: boolean
}

interface RoundResult {
  readonly round: number
  readonly load: string
  readonly singles: Singles
  readonly presses: ReadonlyArray<PressTimings>
  readonly afterUpdateCache: AfterUpdateCache
}

interface PressProgress {
  step: string
  press?: number
  answer?: number
  firstOutput?: number
  promptSeen?: number
  ran?: number
}

interface PressInput {
  readonly caseName: CaseName
  readonly round: number
  readonly key: string
  readonly progress: PressProgress
  readonly prepared?: { readonly startedAt: number; readonly before: Registration | undefined } | undefined
  readonly serverStart?: { readonly readyAt: number; readonly replacedAt: number } | undefined
}

type SdkClient = Awaited<ReturnType<typeof connect>>

interface SpawnedServer {
  readonly child: ChildProcessSpawner.ChildProcessHandle
  readonly endpoints: { readonly url: string; readonly wsUrl: string; readonly at: number }
  readonly readyAt: number
}

interface ActiveServer extends SpawnedServer {
  readonly client: SdkClient
}

const describeError = (error: unknown): string => {
  if (error === null || error === undefined) return String(error)
  if (typeof error !== 'object') return String(error)
  const parts: Array<string> = []
  if ('_tag' in error && error._tag !== undefined) parts.push(String(error._tag))
  if ('message' in error && error.message !== undefined && String(error.message) !== '') parts.push(String(error.message))
  if ('reason' in error && error.reason !== undefined && String(error.reason) !== '') parts.push(String(error.reason))
  if ('hint' in error && error.hint !== undefined && String(error.hint) !== '') parts.push(String(error.hint))
  if ('error' in error && error.error !== undefined) parts.push(`cause: ${describeError(error.error)}`)
  if (parts.length > 0) return parts.join(' | ')
  if (error instanceof Error && error.message !== '') return error.message
  return String(error)
}

const tailOf = (text: string, limit = 2000) => (text.length <= limit ? text : text.slice(text.length - limit))

const decodeEndpoints = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ url: Schema.String, wsUrl: Schema.String })))
const decodeOperations = Schema.decodeUnknownOption(Schema.Struct({ operations: Schema.Array(Schema.Struct({ id: Schema.String })) }))
const decodeRegistration = Schema.decodeUnknownOption(Schema.fromJsonString(Registration))
const decodeRegistrationRecord = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))
const decodeRunAnswer = Schema.decodeUnknownSync(Schema.Struct({ ...Terminal.fields, key: Schema.String }))
const decodeTerminal = Schema.decodeUnknownSync(Terminal)
const decodeTerminalEvent = Schema.decodeUnknownSync(TerminalEvent)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const host = yield* Host
  const argv = yield* (yield* Stdio.Stdio).args
  const options = parseOptions(argv)
  if (options === undefined) return yield* Effect.fail(new Error(usage))
  const repoRoot = path.resolve(import.meta.dirname, '../../..')
  const work = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-terminal-press-' })
  const home = path.join(work, 'home')
  const person = path.join(work, 'person')
  const project = path.join(work, 'project')
  for (const directory of [home, person, project]) yield* fs.makeDirectory(directory, { recursive: true })
  yield* fs.writeFileString(path.join(person, '.zshrc'), "PROMPT='bench%% '\n")

  const shellPath = (yield* fs.exists('/bin/zsh')) ? '/bin/zsh' : '/bin/bash'
  const inherited = yield* host.env
  const pathEnv = inherited['PATH'] ?? '/usr/local/bin:/usr/bin:/bin'
  const shellEnv = {
    HOME: person,
    ZDOTDIR: person,
    SHELL: shellPath,
    PATH: pathEnv,
    TERM: 'xterm-256color',
  }
  const serverEnv = {
    NOTRECODE_HOME: home,
    HOME: person,
    ZDOTDIR: person,
    SHELL: shellPath,
    PATH: pathEnv,
    TERM: 'xterm-256color',
    NOTRECODE_OPEN: '0',
    NODE_NO_WARNINGS: '1',
    ...(yield* testOwnerEnv),
  }

  const buildBundle = Effect.gen(function* () {
    const buildScript = path.join(repoRoot, 'apps', 'cli', 'build.ts')
    // Under apps/cli like the installed dist, so a supervisor the bundle starts resolves its runtime packages
    // (`@lydell/node-pty` among them) from apps/cli/node_modules instead of an empty scratch folder.
    const buildParent = path.join(repoRoot, 'apps', 'cli', '.tmp')
    yield* fs.makeDirectory(buildParent, { recursive: true })
    const buildScratch = yield* fs.makeTempDirectoryScoped({ directory: buildParent, prefix: 'notrecode-terminal-press-build-' })
    const outDir = path.join(buildScratch, 'bundle')
    const child = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [buildScript, '--no-binaries', '--out-dir', outDir], {
        cwd: repoRoot,
        extendEnv: true,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    const [code, stdout, stderr] = yield* Effect.all(
      [child.exitCode, Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))],
      { concurrency: 'unbounded' },
    )
    if (Number(code) !== 0) return yield* Effect.fail(new Error(`could not build the bundle (exit ${Number(code)}):\n${tailOf(stdout)}\n${tailOf(stderr)}`))
    const built = path.join(outDir, 'notre.mjs')
    if (!(yield* fs.exists(built))) return yield* Effect.fail(new Error(`the bundle build wrote no ${built}`))

    return built
  })
  const bundlePath = options.bundle === undefined ? yield* buildBundle : path.resolve(repoRoot, options.bundle)
  const stopChild = (child: ChildProcessSpawner.ChildProcessHandle, signal: 'SIGTERM' | 'SIGKILL') =>
    Effect.gen(function* () {
      yield* child.kill({ killSignal: signal }).pipe(Effect.ignore)
      const exited = yield* child.exitCode.pipe(
        Effect.timeoutOption('10 seconds'),
        Effect.orElseSucceed(() => Option.none()),
      )
      if (Option.isSome(exited)) return
      if (signal === 'SIGKILL') return
      yield* child.kill({ killSignal: 'SIGKILL' }).pipe(Effect.ignore)
      yield* child.exitCode.pipe(Effect.timeoutOption('5 seconds'), Effect.ignore)
    })

  const paths = processPaths(path, home)
  const registrationPath = paths.registration
  const compileCachePath = path.join(home, 'cache', 'node-compile')
  const control = supervisorControl(fs, paths)

  const readRegistration = (file: string) =>
    Effect.gen(function* () {
      if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return undefined
      const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))

      return Option.getOrUndefined(decodeRegistration(text))
    })

  const waitRegistration = (accept: (registration: Registration) => boolean, timeoutMs: number) =>
    Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
      for (;;) {
        const registration = yield* readRegistration(registrationPath)
        if (registration !== undefined && accept(registration)) return registration
        if ((yield* Clock.currentTimeMillis) >= deadline) return undefined
        yield* Effect.sleep('5 millis')
      }
    })

  const waitSupervisorGone = (pid: number, timeoutMs: number) =>
    Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + timeoutMs
      for (;;) {
        const alive = yield* host.isAlive(pid)
        const registration = yield* readRegistration(registrationPath)
        if (!alive && registration === undefined) return true
        if ((yield* Clock.currentTimeMillis) >= deadline) return false
        yield* Effect.sleep('5 millis')
      }
    })

  const spawnScratchServer = Effect.gen(function* () {
    const child = yield* spawner.spawn(
      ChildProcess.make(host.execPath, [bundlePath, 'serve', '--port', '0', '--no-hot', '--json'], {
        cwd: project,
        env: serverEnv,
        extendEnv: false,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        killSignal: 'SIGTERM',
      }),
    )
    const address = yield* Deferred.make<{ readonly url: string; readonly wsUrl: string; readonly at: number }>()
    const stderrTail = yield* Ref.make<ReadonlyArray<string>>([])
    yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line =>
        Option.match(decodeEndpoints(line), {
          onNone: () => Effect.void,
          onSome: endpoints => Effect.flatMap(Clock.currentTimeMillis, at => Deferred.succeed(address, { ...endpoints, at })).pipe(Effect.asVoid),
        }),
      ),
      Effect.forkScoped,
    )
    yield* child.stderr.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => Ref.update(stderrTail, lines => [...lines.slice(-19), line])),
      Effect.forkScoped,
    )
    const arrived = yield* Effect.raceFirst(
      Deferred.await(address).pipe(Effect.map(endpoints => ({ _tag: 'address' as const, endpoints }))),
      child.exitCode.pipe(Effect.map(code => ({ _tag: 'exit' as const, code: Number(code) }))),
    ).pipe(Effect.timeoutOption('120 seconds'))
    const lastStderr = (yield* Ref.get(stderrTail)).join('\n')
    const fail = (message: string) =>
      Effect.gen(function* () {
        yield* stopChild(child, 'SIGTERM')
        return yield* Effect.fail(new Error(message))
      })
    if (Option.isNone(arrived)) return yield* fail(`the scratch server printed no address in 120 s; stderr:\n${lastStderr}`)
    if (arrived.value._tag === 'exit') return yield* fail(`the scratch server exited ${arrived.value.code} before printing an address; stderr:\n${lastStderr}`)
    const endpoints = arrived.value.endpoints

    return { child, endpoints, readyAt: endpoints.at }
  })

  const activeRef = yield* Ref.make<ActiveServer | undefined>(undefined)

  const stopActiveServer = Effect.gen(function* () {
    const current = yield* Ref.getAndSet(activeRef, undefined)
    if (current === undefined) return
    yield* Effect.tryPromise({ try: () => current.client.close(), catch: error => new Error(describeError(error)) }).pipe(Effect.ignore)
    yield* stopChild(current.child, 'SIGTERM')
  })

  const activateServer = (spawned: SpawnedServer) =>
    Effect.gen(function* () {
      const token = (yield* fs.readFileString(path.join(home, 'secrets', 'SERVER_OWNER'))).trim()
      const client = yield* Effect.tryPromise({
        try: () => connect(spawned.endpoints.url, { token }),
        catch: error => new Error(`could not connect to the scratch server: ${describeError(error)}`),
      }).pipe(Effect.tapError(() => stopChild(spawned.child, 'SIGTERM')))
      const active: ActiveServer = { ...spawned, client }
      yield* Ref.set(activeRef, active)

      return active
    })

  yield* activateServer(yield* spawnScratchServer)

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      const current = yield* Ref.get(activeRef)
      if (current !== undefined) {
        yield* Effect.tryPromise({
          try: () => current.client.call('processes.shutdown', { confirm: true }),
          catch: error => new Error(describeError(error)),
        }).pipe(Effect.timeoutOption('30 seconds'), Effect.ignore)
        yield* stopActiveServer
      }
      const registration = yield* readRegistration(registrationPath)
      if (registration !== undefined) {
        yield* control.exchange({ op: 'shutdown', input: {} }, { timeoutMs: 5_000 }).pipe(Effect.ignore)
        yield* waitSupervisorGone(registration.pid, 10_000).pipe(Effect.ignore)
      }
    }),
  )

  const requireActive = Effect.flatMap(Ref.get(activeRef), current =>
    current === undefined ? Effect.fail(new Error('no scratch server is running')) : Effect.succeed(current),
  )

  const callSdkWith = (client: SdkClient, operation: string, input: Schema.Json) =>
    Effect.tryPromise({
      try: () => client.call(operation, input),
      catch: error => new Error(`${operation} failed: ${describeError(error)}`),
    })

  const callSdk = (operation: string, input: Schema.Json) => Effect.flatMap(requireActive, current => callSdkWith(current.client, operation, input))

  const newCasesSupported = yield* callSdk('operations.list', { prefix: 'processes.' }).pipe(
    Effect.map(raw =>
      Option.match(decodeOperations(raw), {
        onNone: () => false,
        onSome: decoded => {
          const ids = new Set(decoded.operations.map(row => row.id))
          return ids.has('processes.prepare') && ids.has('processes.replaceIdle')
        },
      }),
    ),
    Effect.orElseSucceed(() => false),
  )
  const serverStartRounds = serverStartRoundsOf(options.rounds)

  const shutdownSupervisor = Effect.gen(function* () {
    const before = yield* readRegistration(registrationPath)
    yield* callSdk('processes.shutdown', { confirm: true })
    if (before === undefined) return
    const gone = yield* waitSupervisorGone(before.pid, 15_000)
    if (!gone) return yield* Effect.fail(new Error(`the supervisor pid ${before.pid} still ran 15 s after processes.shutdown`))
  })

  const rewriteBuild = (build: string) =>
    Effect.gen(function* () {
      const text = yield* fs.readFileString(registrationPath)
      const record = decodeRegistrationRecord(text)
      const pending = `${registrationPath}.bench.tmp`
      yield* fs.writeFileString(pending, JSON.stringify({ ...record, build }))
      yield* fs.rename(pending, registrationPath)
    })

  const openTerminal = (key: string) =>
    Effect.gen(function* () {
      const raw = yield* callSdk('terminal.open', { thread: 'bench', key, size: { cols: 100, rows: 30 } })

      return decodeTerminal(raw)
    })

  const closeTerminal = (name: string) =>
    callSdk('terminal.close', { name }).pipe(
      Effect.timeoutOption('10 seconds'),
      Effect.flatMap(result => (Option.isNone(result) ? Effect.fail(new Error(`terminal.close ${name} did not answer in 10 s`)) : Effect.void)),
    )

  const prepareCase = (caseName: ExistingCaseName, round: number) =>
    Effect.gen(function* () {
      if (caseName === 'running') {
        yield* openTerminal(`helper-${round}`)
        return undefined
      }
      yield* shutdownSupervisor
      if (caseName === 'stopped') return undefined
      const idle = yield* openTerminal(`idle-${round}-${slugOf(caseName)}`)
      yield* closeTerminal(idle.name)
      const registration = yield* waitRegistration(() => true, 5_000)
      if (registration === undefined) return yield* Effect.fail(new Error(`no supervisor registration after closing a terminal in round ${round}`))
      yield* rewriteBuild('other-build')
      if (caseName === 'other build') return undefined
      const existedBefore = yield* fs.exists(compileCachePath).pipe(Effect.orElseSucceed(() => false))
      yield* fs.remove(compileCachePath, { recursive: true, force: true })

      return existedBefore
    })

  const followAndResize = async (
    client: SdkClient,
    name: string,
    progress: PressProgress,
  ): Promise<{ readonly firstOutput: number; readonly promptSeen: number; readonly ran: number }> => {
    const iterable = client.stream('terminal.follow', { name })
    const iterator = iterable[Symbol.asyncIterator]()
    const firstPull = iterator.next()
    const resized = client.call('terminal.resize', { name, size: { cols: 100, rows: 30 } }).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    )
    progress.step = 'the first Output line of terminal.follow'
    let firstOutput: number | undefined
    let promptSeen: number | undefined
    let ran: number | undefined
    let output = ''
    let next = await firstPull
    while (!next.done) {
      const event = decodeTerminalEvent(next.value)
      const at = WallClock.currentTimeMillis()
      if (event._tag === 'Output') {
        if (firstOutput === undefined && event.text !== '') {
          firstOutput = at
          progress.firstOutput = at
          progress.step = 'the Waiting event with until: null from terminal.follow'
        }
        output += event.text
        if (ran === undefined && output.includes('BENCH-RAN')) {
          ran = at
          progress.ran = at
          progress.step = 'the end of terminal.follow'
        }
      } else if (event._tag === 'Waiting') {
        if (event.until === null && promptSeen === undefined) {
          promptSeen = at
          progress.promptSeen = at
          progress.step = 'BENCH-RAN in the output of terminal.follow'
        }
      } else if (event._tag === 'Ended') {
        break
      }
      if (firstOutput !== undefined && promptSeen !== undefined && ran !== undefined) break
      next = await iterator.next()
    }
    if (typeof iterator.return === 'function') await iterator.return().catch(() => undefined)
    const resizedResult = await resized
    if (!resizedResult.ok) throw new Error(`terminal.resize failed: ${describeError(resizedResult.error)}`)
    if (firstOutput === undefined) throw new Error(`terminal.follow ended before its first Output line; output: ${JSON.stringify(output.slice(-400))}`)
    if (promptSeen === undefined) throw new Error(`terminal.follow ended before Waiting { until: null }; output: ${JSON.stringify(output.slice(-400))}`)
    if (ran === undefined) throw new Error(`terminal.follow ended before BENCH-RAN; output: ${JSON.stringify(output.slice(-400))}`)
    return { firstOutput, promptSeen, ran }
  }

  const executePress = (input: PressInput) =>
    Effect.gen(function* () {
      const current = yield* requireActive
      const client = current.client
      const before = input.prepared === undefined ? yield* readRegistration(registrationPath) : input.prepared.before
      const press = yield* Clock.currentTimeMillis
      input.progress.press = press
      input.progress.step = 'the answer of terminal.run'
      const rawAnswer = yield* callSdkWith(client, 'terminal.run', {
        thread: 'bench',
        text: "printf 'BENCH-%s\\n' RAN",
        key: input.key,
        open: [],
      })
      const answerAt = yield* Clock.currentTimeMillis
      input.progress.answer = answerAt
      const answer = decodeRunAnswer(rawAnswer)
      input.progress.step = 'the supervisor registration after the press'
      const after = yield* waitRegistration(() => true, 5_000)
      if (after === undefined) return yield* Effect.fail(new Error(`no supervisor registration after the ${input.caseName} press`))
      const supervisorUp = before?.pid !== after.pid ? after.startedAt : undefined
      if (input.caseName === 'running' && supervisorUp !== undefined)
        return yield* Effect.fail(
          new Error(`the running press started a new supervisor (pid ${before?.pid ?? 'none'} → ${after.pid}); the helper did not keep one up`),
        )
      if (input.caseName === 'server started after an update' && supervisorUp !== undefined)
        return yield* Effect.fail(
          new Error(`the ${input.caseName} press started a new supervisor (pid ${before?.pid ?? 'none'} → ${after.pid}) after the server already replaced it`),
        )
      if (
        (input.caseName === 'stopped' ||
          input.caseName === 'other build' ||
          input.caseName === 'after an update' ||
          input.caseName === 'button reached first') &&
        supervisorUp === undefined
      )
        return yield* Effect.fail(new Error(`the ${input.caseName} press reused supervisor pid ${after.pid} instead of starting a new one`))
      input.progress.step = 'the terminal.follow subscription'
      const followed = yield* Effect.tryPromise({
        try: () => followAndResize(client, answer.name, input.progress),
        catch: error => new Error(`round ${input.round} ${input.caseName} press failed: ${describeError(error)}`),
      })
      input.progress.step = 'the answer of terminal.close'
      yield* closeTerminal(answer.name)

      return {
        caseName: input.caseName,
        round: input.round,
        key: input.key,
        press,
        supervisorUp: supervisorUp ?? null,
        shell: answer.startedAt,
        answer: answerAt,
        firstOutput: followed.firstOutput,
        promptSeen: followed.promptSeen,
        ran: followed.ran,
        ...(input.prepared === undefined ? {} : { prepareStarted: input.prepared.startedAt }),
        ...(input.serverStart === undefined ? {} : { serverReady: input.serverStart.readyAt, replaced: input.serverStart.replacedAt }),
      } satisfies PressTimings
    })

  const timedPress = (input: PressInput) =>
    executePress(input).pipe(
      Effect.timeoutOption('60 seconds'),
      Effect.flatMap(result =>
        Option.isNone(result)
          ? Effect.fail(new Error(`the ${input.caseName} press in round ${input.round} did not finish in 60 s; missing step: ${input.progress.step}`))
          : Effect.succeed(result.value),
      ),
      Effect.mapError(error =>
        error.message.startsWith('the ') || error.message.startsWith('round ') || error.message.startsWith('no supervisor')
          ? error
          : new Error(`round ${input.round} ${input.caseName} press failed before ${input.progress.step}: ${error.message}`),
      ),
    )

  const runPress = (caseName: ExistingCaseName, round: number) =>
    timedPress({
      caseName,
      round,
      key: `run-${round}-${slugOf(caseName)}`,
      progress: { step: 'the answer of terminal.run' },
    })

  const waitReplaced = (input: { readonly oldPid: number; readonly build: string; readonly timeoutMs: number }) =>
    Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + input.timeoutMs
      for (;;) {
        const registration = yield* readRegistration(registrationPath)
        if (registration !== undefined && registration.pid !== input.oldPid && registration.build === input.build) {
          const ping = yield* control.ping(750)
          if (ping !== undefined && ping.pid === registration.pid && !(yield* host.isAlive(input.oldPid)))
            return { registration, at: yield* Clock.currentTimeMillis }
        }
        if ((yield* Clock.currentTimeMillis) >= deadline)
          return yield* Effect.fail(
            new Error(
              `the idle supervisor from another build was not replaced within ${input.timeoutMs} ms after the server was ready (no page call was made)`,
            ),
          )
        yield* Effect.sleep('5 millis')
      }
    })

  const runButtonReachedCase = (round: number) =>
    Effect.gen(function* () {
      yield* shutdownSupervisor
      const before = yield* readRegistration(registrationPath)
      const progress: PressProgress = { step: 'the answer of terminal.run' }
      const started = yield* Deferred.make<number>()
      const prepareFiber = yield* Effect.forkScoped(
        Effect.gen(function* () {
          const at = yield* Clock.currentTimeMillis
          yield* Deferred.succeed(started, at)
          yield* callSdk('processes.prepare', {})
        }),
      )
      const prepareStarted = yield* Deferred.await(started)
      const remaining = prepareStarted + 300 - (yield* Clock.currentTimeMillis)
      if (remaining > 0) yield* Effect.sleep(Duration.millis(remaining))
      const press = yield* timedPress({
        caseName: 'button reached first',
        round,
        key: `run-${round}-${slugOf('button reached first')}`,
        progress,
        prepared: { startedAt: prepareStarted, before },
      })
      yield* Fiber.join(prepareFiber)

      return press
    })

  const runServerStartCase = (round: number) =>
    Effect.gen(function* () {
      yield* shutdownSupervisor
      const idle = yield* openTerminal(`idle-${round}-server-start`)
      yield* closeTerminal(idle.name)
      const registration = yield* waitRegistration(() => true, 5_000)
      if (registration === undefined) return yield* Effect.fail(new Error(`no supervisor registration after closing a terminal in round ${round}`))
      const currentBuild = registration.build
      if (currentBuild === undefined) return yield* Effect.fail(new Error(`the supervisor registration in round ${round} named no build`))
      yield* rewriteBuild('other-build')
      const oldPid = registration.pid
      yield* stopActiveServer
      if ((yield* Ref.get(activeRef)) !== undefined)
        return yield* Effect.fail(new Error(`the previous scratch server client was not stopped before the fresh server start in round ${round}`))
      const spawned = yield* spawnScratchServer
      // No client exists yet: the replacement must come from the fresh server's serves entry alone.
      const replaced = yield* waitReplaced({ oldPid, build: currentBuild, timeoutMs: 30_000 }).pipe(Effect.tapError(() => stopChild(spawned.child, 'SIGTERM')))
      yield* activateServer(spawned)
      return yield* timedPress({
        caseName: 'server started after an update',
        round,
        key: `run-${round}-${slugOf('server started after an update')}`,
        progress: { step: 'the answer of terminal.run' },
        serverStart: { readyAt: spawned.readyAt, replacedAt: replaced.at },
      })
    })

  const uptimeLine = Effect.gen(function* () {
    const printed = yield* spawner.string(ChildProcess.make('/usr/bin/uptime', [], { stdin: 'ignore', stderr: 'ignore' })).pipe(Effect.option)
    if (Option.isSome(printed)) return printed.value.trim()
    const loads = yield* host.loadAverage

    return loads === undefined ? 'load average unavailable' : `load average: ${loads.join(' ')}`
  })

  const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeNanos
      yield* effect
      const ended = yield* Clock.currentTimeNanos

      return Number(ended - started) / 1e6
    })

  const psArgs = ['-A', '-o', 'pid=,pgid=,tpgid=,tty=,comm=']
  const probeAtPrompt = (pid: number) =>
    Effect.gen(function* () {
      const table = yield* spawner.string(ParsedCommand.make('ps', psArgs))
      const foreground = foregroundOf({ table, shell: pid })
      if (foreground === undefined) return false
      const modes = yield* spawner.string(ParsedCommand.make('sh', ['-c', 'stty -a < "$1"', 'sh', `/dev/${foreground.tty}`]))

      return readsKeys(modes, foreground.shell)
    })
  const waitProbePrompt = (pid: number) =>
    Effect.gen(function* () {
      const deadline = (yield* Clock.currentTimeMillis) + 10_000
      for (;;) {
        if (yield* probeAtPrompt(pid).pipe(Effect.orElseSucceed(() => false))) return true
        if ((yield* Clock.currentTimeMillis) >= deadline) return false
        yield* Effect.sleep('20 millis')
      }
    })
  const promptCheckOnce = (pid: number) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeNanos
      const table = yield* spawner.string(ParsedCommand.make('ps', psArgs))
      const foreground = foregroundOf({ table, shell: pid })
      if (foreground === undefined) return yield* Effect.fail(new Error(`the probe shell pid ${pid} is not in the ps table`))
      const modes = yield* spawner.string(ParsedCommand.make('sh', ['-c', 'stty -a < "$1"', 'sh', `/dev/${foreground.tty}`]))
      const ended = yield* Clock.currentTimeNanos
      if (!readsKeys(modes, foreground.shell)) return yield* Effect.fail(new Error(`the probe shell pid ${pid} is not at its prompt`))

      return Number(ended - started) / 1e6
    })

  const measureSingles = (round: number) =>
    Effect.gen(function* () {
      const listSamples: Array<number> = []
      for (let run = 0; run < 5; run += 1) {
        const ms = yield* timed(callSdk('terminal.list', {}))
        listSamples.push(round1(ms))
      }
      const pageSamples: Array<number> = []
      for (let run = 0; run < 5; run += 1) {
        const ms = yield* timed(callSdk('runtime.info', {}))
        pageSamples.push(round1(ms))
      }
      const probe = yield* openTerminal(`probe-${round}`)
      if (probe.pid === null) return yield* Effect.fail(new Error(`the probe terminal ${probe.name} started without a pid`))
      const ready = yield* waitProbePrompt(probe.pid)
      if (!ready) return yield* Effect.fail(new Error(`the probe terminal ${probe.name} did not reach its prompt in 10 s`))
      const promptMs = yield* promptCheckOnce(probe.pid)
      yield* closeTerminal(probe.name)
      const quiet = { stdin: 'ignore' as const, stdout: 'ignore' as const, stderr: 'ignore' as const }
      const nodeMs = yield* timed(spawner.exitCode(ChildProcess.make(host.execPath, ['-e', '0'], { ...quiet, extendEnv: true })))
      const bundleMs = yield* timed(spawner.exitCode(ChildProcess.make(host.execPath, [bundlePath, '--version'], { ...quiet, extendEnv: true })))
      const shellMs = yield* timed(
        spawner.exitCode(
          ChildProcess.make(shellPath, ['-l', '-i', '-c', 'exit'], {
            ...quiet,
            cwd: person,
            env: shellEnv,
            extendEnv: false,
          }),
        ),
      )

      return {
        listTrip: round1(medianOf(listSamples)),
        listTripSamples: listSamples,
        pageTrip: round1(medianOf(pageSamples)),
        pageTripSamples: pageSamples,
        promptCheck: round1(promptMs),
        node: round1(nodeMs),
        bundle: round1(bundleMs),
        shellFiles: round1(shellMs),
      } satisfies Singles
    })

  if (options.burners > 0) {
    yield* Effect.forEach(
      Array.from({ length: options.burners }, (_, index) => index),
      () =>
        Effect.acquireRelease(
          spawner.spawn(
            ChildProcess.make(host.execPath, ['-e', 'for(;;){}'], {
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'ignore',
              extendEnv: true,
            }),
          ),
          burner => stopChild(burner, 'SIGKILL'),
        ),
      { discard: true },
    )
  }

  const header = `rounds ${options.rounds} · burners ${options.burners}${options.label === '' ? '' : ` · label ${options.label}`}`
  yield* Console.log(header)

  const results: Array<RoundResult> = []
  for (let round = 1; round <= options.rounds; round += 1) {
    const load = yield* uptimeLine
    yield* Console.log(`Round ${round} ${load}`)
    const presses: Array<PressTimings> = []
    let afterUpdateCache: AfterUpdateCache = { existedBefore: false, existsAfter: false }
    for (const caseName of cases) {
      if (!newCasesSupported && (caseName === 'button reached first' || caseName === 'server started after an update')) continue
      if (caseName === 'button reached first') {
        presses.push(yield* runButtonReachedCase(round))
        continue
      }
      if (caseName === 'server started after an update') {
        if (round <= serverStartRounds) presses.push(yield* runServerStartCase(round))
        continue
      }
      const prepared = yield* prepareCase(caseName, round)
      presses.push(yield* runPress(caseName, round))
      if (caseName === 'after an update') {
        afterUpdateCache = {
          existedBefore: prepared === true,
          existsAfter: yield* fs.exists(compileCachePath).pipe(Effect.orElseSucceed(() => false)),
        }
      }
    }
    const singles = yield* measureSingles(round)
    results.push({ round, load, singles, presses, afterUpdateCache })
  }

  const roundHeaders = ['part', ...results.map(result => `round ${result.round}`), 'median']

  for (const caseName of cases) {
    if (!newCasesSupported && (caseName === 'button reached first' || caseName === 'server started after an update')) {
      yield* Console.log(`\n${caseName}\nnot in this build`)
      continue
    }
    const caseResults = results.filter(result => result.presses.some(each => each.caseName === caseName))
    const perRound = caseResults.map(result => result.presses.find(each => each.caseName === caseName))
    const headers = ['part', ...caseResults.map(result => `round ${result.round}`), 'median']
    const parts: Array<{ readonly name: string; readonly value: (press: PressTimings) => number }> =
      caseName === 'running'
        ? [
            { name: 'press → shell started', value: press => press.shell - press.press },
            { name: 'shell started → answer', value: press => press.answer - press.shell },
            { name: 'shell started → first output', value: press => press.firstOutput - press.shell },
            { name: 'first output → prompt seen', value: press => press.promptSeen - press.firstOutput },
            { name: 'prompt seen → ran', value: press => press.ran - press.promptSeen },
            { name: 'press → ran', value: press => press.ran - press.press },
          ]
        : caseName === 'server started after an update'
          ? [
              { name: 'server ready → replaced', value: press => (press.replaced ?? press.press) - (press.serverReady ?? press.press) },
              { name: 'press → shell started', value: press => press.shell - press.press },
              { name: 'shell started → answer', value: press => press.answer - press.shell },
              { name: 'shell started → first output', value: press => press.firstOutput - press.shell },
              { name: 'first output → prompt seen', value: press => press.promptSeen - press.firstOutput },
              { name: 'prompt seen → ran', value: press => press.ran - press.promptSeen },
              { name: 'press → ran', value: press => press.ran - press.press },
            ]
          : [
              { name: 'press → supervisor up', value: press => (press.supervisorUp ?? press.press) - press.press },
              { name: 'supervisor up → shell started', value: press => press.shell - (press.supervisorUp ?? press.shell) },
              { name: 'shell started → answer', value: press => press.answer - press.shell },
              { name: 'shell started → first output', value: press => press.firstOutput - press.shell },
              { name: 'first output → prompt seen', value: press => press.promptSeen - press.firstOutput },
              { name: 'prompt seen → ran', value: press => press.ran - press.promptSeen },
              { name: 'press → ran', value: press => press.ran - press.press },
            ]
    const rows = parts.map(part => {
      const values = perRound.flatMap(press => (press === undefined ? [] : [part.value(press)]))
      return [part.name, ...perRound.map(press => (press === undefined ? '—' : printNumber(part.value(press)))), printNumber(medianOf(values))]
    })
    const title = caseName === 'server started after an update' ? `${caseName} (${caseResults.length} rounds)` : caseName
    yield* Console.log(`\n${title}\n${formatTable(headers, rows)}`)
    if (caseName === 'button reached first')
      yield* Console.log(
        'note: the press starts 300 ms after processes.prepare is sent, as a hand moving to the button and opening the menu; a negative press → supervisor up means the supervisor came up before the press.',
      )
    if (caseName === 'after an update') {
      const cacheRows = results.map(result => [
        `round ${result.round}`,
        result.afterUpdateCache.existedBefore ? 'yes' : 'no',
        result.afterUpdateCache.existsAfter ? 'yes' : 'no',
      ])
      yield* Console.log(`\nafter an update cache (cache/node-compile)\n${formatTable(['round', 'existed before removal', 'exists after press'], cacheRows)}`)
    }
  }

  const singleParts: Array<{ readonly name: string; readonly value: (singles: Singles) => number }> = [
    { name: 'list trip', value: singles => singles.listTrip },
    { name: 'page trip', value: singles => singles.pageTrip },
    { name: 'prompt check', value: singles => singles.promptCheck },
    { name: 'node', value: singles => singles.node },
    { name: 'bundle', value: singles => singles.bundle },
    { name: 'shell files', value: singles => singles.shellFiles },
  ]
  const singleRows = singleParts.map(part => {
    const values = results.map(result => part.value(result.singles))
    return [part.name, ...values.map(printNumber), printNumber(medianOf(values))]
  })
  yield* Console.log(`\nsingle numbers\n${formatTable(roundHeaders, singleRows)}`)

  const raw = {
    label: options.label === '' ? null : options.label,
    rounds: options.rounds,
    burners: options.burners,
    serverStartRounds: newCasesSupported ? serverStartRounds : 0,
    roundsData: results.map(result => ({
      round: result.round,
      load: result.load,
      singles: result.singles,
      presses: result.presses,
      afterUpdateCache: result.afterUpdateCache,
    })),
  }
  yield* Console.log(`BENCH-JSON ${JSON.stringify(raw)}`)
})

NodeRuntime.runMain(program.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, layerNode))))
