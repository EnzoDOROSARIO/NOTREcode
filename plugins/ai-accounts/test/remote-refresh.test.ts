import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Deferred, Effect, Ref, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { accountsAdd, accountsList, accountsRefresh, localHost } from '../src/contracts.ts'
import { accountsKernel } from './harness.ts'

/**
 * A CLI whose usage command answers only once its stdin reaches end-of-file: the shape a one-reply probe has
 * (`opencode api GET …`, and any CLI that reads stdin before it prints). Written inline so no fixture file runs real
 * commands: it reads its stdin, then prints OpenCode's three Go windows.
 */
const answersOnEof = `
process.stdin.resume()
process.stdin.on('end', () => {
  process.stdout.write(${JSON.stringify(
    `${JSON.stringify({
      location: 'workspace',
      data: {
        workspace: { id: 'fake-workspace' },
        go: {
          rolling: { percent: 25, limited: false, resetsAt: null },
          weekly: { percent: 50, limited: false, resetsAt: null },
          monthly: { percent: 10, limited: false, resetsAt: null },
        },
        budgets: [],
      },
    })}\n`,
  )})
})
`

/** The shape of the fleet plugin's `fleet.run`, which ai-accounts calls by id. */
const fleetRun = defineOperation({
  id: 'fleet.run',
  kind: 'mutation',
  input: Schema.Struct({
    command: Schema.String,
    workerId: Schema.optionalKey(Schema.String),
    placement: Schema.optionalKey(Schema.String),
    timeoutMs: Schema.optionalKey(Schema.Number),
  }),
  output: Schema.Struct({
    placement: Schema.Struct({ workerId: Schema.String }),
    result: Schema.Struct({ exitCode: Schema.NullOr(Schema.Number), stdout: Schema.String, stderr: Schema.String }),
  }),
})

/** The shape of the fleet plugin's `fleet.exec` subscription: one frame per output chunk, then exactly one exit. */
const fleetExecEvent = Schema.Union([
  Schema.TaggedStruct('Stdout', { text: Schema.String }),
  Schema.TaggedStruct('Stderr', { text: Schema.String }),
  Schema.TaggedStruct('Applied', { changed: Schema.Number, conflicts: Schema.Array(Schema.String), truncated: Schema.Boolean }),
  Schema.TaggedStruct('Exited', {
    exitCode: Schema.NullOr(Schema.Number),
    signal: Schema.NullOr(Schema.String),
    timedOut: Schema.Boolean,
    ranOn: Schema.String,
  }),
])
type FleetExecEvent = typeof fleetExecEvent.Type

/** The shape of the fleet plugin's `fleet.exec`, which ai-accounts streams by id for an exchange. */
const fleetExec = defineOperation({
  id: 'fleet.exec',
  kind: 'subscription',
  input: Schema.Struct({
    workerId: Schema.String,
    binary: Schema.String,
    args: Schema.Array(Schema.String),
    env: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
    stdin: Schema.optionalKey(Schema.String),
    returnEdits: Schema.optionalKey(Schema.Boolean),
    timeoutMs: Schema.optionalKey(Schema.Number),
  }),
  output: fleetExecEvent,
})

/**
 * A worker in this process, holding the real worker's stdin rule: no text means the program's stdin is `ignore`, and a
 * text is written then closed (`plugins/fleet/src/worker.ts`).
 */
const fakeWorker = definePlugin({
  id: 'fake-worker',
  version: '1.0.0',
  operations: [fleetRun, fleetExec],
  setup: Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    return [
      contribute(fleetRun).impl({
        name: 'here',
        run: input =>
          Effect.scoped(
            Effect.gen(function* () {
              const handle = yield* spawner.spawn(ChildProcess.make('/bin/sh', ['-c', input.command], { stdin: 'ignore' }))
              const [exitCode, stdout, stderr] = yield* Effect.all(
                [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
                { concurrency: 'unbounded' },
              )

              return { placement: { workerId: input.workerId ?? 'here' }, result: { exitCode: Number(exitCode), stdout, stderr } }
            }),
          ).pipe(Effect.orDie),
      }),
      contribute(fleetExec).impl({
        name: 'here',
        run: input =>
          Stream.scoped(
            Stream.unwrap(
              Effect.orDie(
                Effect.gen(function* () {
                  const handle = yield* spawner.spawn(
                    ChildProcess.make(input.binary, [...input.args], {
                      env: Object.fromEntries(Object.entries(input.env ?? {}).map(([name, value]) => [name, value ?? undefined])),
                      extendEnv: true,
                      stdin: (input.stdin ?? null) === null ? 'ignore' : 'pipe',
                      stdout: 'pipe',
                      stderr: 'pipe',
                      forceKillAfter: '1 second',
                    }),
                  )
                  if (input.stdin !== undefined) yield* Stream.run(Stream.make(new TextEncoder().encode(input.stdin)), handle.stdin).pipe(Effect.ignore)

                  return Stream.orDie(
                    Stream.merge(
                      Stream.merge(
                        handle.stdout.pipe(
                          Stream.decodeText(),
                          Stream.map((text): FleetExecEvent => ({ _tag: 'Stdout', text })),
                        ),
                        handle.stderr.pipe(
                          Stream.decodeText(),
                          Stream.map((text): FleetExecEvent => ({ _tag: 'Stderr', text })),
                        ),
                      ),
                      Stream.fromEffect(handle.exitCode).pipe(
                        Stream.map((exitCode): FleetExecEvent => ({
                          _tag: 'Exited',
                          exitCode: Number(exitCode),
                          signal: null,
                          timedOut: false,
                          ranOn: input.workerId,
                        })),
                      ),
                    ),
                  )
                }),
              ),
            ),
          ),
      }),
    ]
  }),
})

/**
 * A worker that creates a profile directory and answers nothing else: `fleet.run` alone, and the CLI is not installed
 * there. What a worker that is connected but cannot read the account looks like.
 */
const brokenWorker = definePlugin({
  id: 'broken-worker',
  version: '1.0.0',
  operations: [fleetRun],
  setup: Effect.succeed([
    contribute(fleetRun).impl({
      name: 'broken',
      run: input =>
        Effect.succeed({
          placement: { workerId: input.workerId ?? 'here' },
          result: { exitCode: input.command.includes('mkdir') ? 0 : 127, stdout: '', stderr: '' },
        }),
    }),
  ]),
})

/** What `answersOnEof` prints: OpenCode's workspace envelope with its three Go windows. */
const opencodeGoUsage = `${JSON.stringify({
  location: 'workspace',
  data: {
    workspace: { id: 'fake-workspace' },
    go: {
      rolling: { percent: 25, limited: false, resetsAt: null },
      weekly: { percent: 50, limited: false, resetsAt: null },
      monthly: { percent: 10, limited: false, resetsAt: null },
    },
    budgets: [],
  },
})}\n`

/** What a test learns from the worker: the exchange happened, how often, and a sweep on a host has finished. */
interface WorkerSignals {
  /** Completes when `fleet.exec` is called: a background sweep reached the worker. */
  readonly asked: Deferred.Deferred<void>
  /** Completes when `accounts.refresh` returns for a remote host, so its reading is stored. */
  readonly remoteSettled: Deferred.Deferred<void>
  /** Completes when `accounts.refresh` returns for `localHost`. */
  readonly localSettled: Deferred.Deferred<void>
  /** How many exchanges the worker was asked for. */
  readonly calls: Ref.Ref<number>
}

/**
 * A worker in this process that answers one quota exchange instead of spawning a CLI: `fleet.exec` counts the call,
 * completes `asked` and prints the Go windows the reading parses, while `fleet.run` only reports the profile directory
 * it was asked to create. The refresh hooks say when a sweep has landed, so no test sleeps to find out.
 */
const answeringWorker = (signals: WorkerSignals) =>
  definePlugin({
    id: 'answering-worker',
    version: '1.0.0',
    operations: [fleetRun, fleetExec],
    setup: Effect.succeed([
      contribute(fleetRun).impl({
        name: 'answering',
        run: input => Effect.succeed({ placement: { workerId: input.workerId ?? 'here' }, result: { exitCode: 0, stdout: '', stderr: '' } }),
      }),
      contribute(fleetExec).impl({
        name: 'answering',
        run: () =>
          Stream.unwrap(
            Ref.update(signals.calls, count => count + 1).pipe(
              Effect.andThen(Deferred.succeed(signals.asked, undefined)),
              Effect.as(
                Stream.fromIterable<FleetExecEvent>([
                  { _tag: 'Stdout', text: opencodeGoUsage },
                  { _tag: 'Exited', exitCode: 0, signal: null, timedOut: false, ranOn: 'worker-1' },
                ]),
              ),
            ),
          ),
      }),
      contribute(accountsRefresh).around({
        name: 'settled',
        wrap: next => input =>
          next(input).pipe(
            Effect.tap(() => Deferred.succeed(input.host === undefined || input.host === localHost ? signals.localSettled : signals.remoteSettled, undefined)),
          ),
      }),
    ]),
  })

/** The quota windows a view holds, as `[id, usedPercent]` pairs; none when no reading is recorded. */
const windowsOf = (quota: { readonly windows: ReadonlyArray<{ readonly id: string; readonly usedPercent: number }> } | null | undefined) =>
  (quota?.windows ?? []).map(window => [window.id, window.usedPercent])

describe('the background refresh', () => {
  it.live("reads a remote account's quota through the worker that holds its profile", () =>
    Effect.gen(function* () {
      const { kernel, profilesRoot } = yield* accountsKernel({
        accounts: { cli: { opencode: { binary: process.execPath, args: ['-e', answersOnEof] } }, cliTimeoutMs: 10_000 },
        plugins: [fakeWorker],
      })
      yield* kernel.invoke(accountsAdd, { id: 'opencode-r', kind: 'opencode', host: 'worker-1', profileDir: `${profilesRoot}-worker/opencode-r` })
      const [refreshed] = yield* kernel.invoke(accountsRefresh, {})
      assert.strictEqual(refreshed?.quota?.state, 'known', "a refresh reads a remote account's quota, not only a local one")
      assert.deepStrictEqual(windowsOf(refreshed?.quota), [
        ['rolling', 25],
        ['weekly', 50],
        ['monthly', 10],
      ])
      // Stored, not only returned: the next read sees the reading without another worker round trip.
      const [stored] = yield* kernel.invoke(accountsList, {})
      assert.deepInclude(stored?.quota ?? {}, { state: 'known', remainingPercent: 50 })
    }),
  )

  it.live('leaves a remote account alone when its worker cannot answer: no error, no exhaustion, no sign-out', () =>
    Effect.gen(function* () {
      const { kernel, profilesRoot } = yield* accountsKernel({ accounts: { cliTimeoutMs: 10_000 }, plugins: [brokenWorker] })
      yield* kernel.invoke(accountsAdd, { id: 'opencode-b', kind: 'opencode', host: 'worker-1', profileDir: `${profilesRoot}-worker/opencode-b` })
      const [refreshed] = yield* kernel.invoke(accountsRefresh, {})
      assert.isNull(refreshed?.quota, 'a read that never answered records no quota')
      assert.strictEqual(refreshed?.auth?.state, 'unknown', 'a worker that cannot answer never signs the account out')
      assert.match(refreshed?.auth?.detail ?? '', /exit 127/)
    }),
  )

  it.live('reads a remote account in the background sweep when refreshRemote is on', () =>
    Effect.gen(function* () {
      const signals: WorkerSignals = {
        asked: yield* Deferred.make<void>(),
        remoteSettled: yield* Deferred.make<void>(),
        localSettled: yield* Deferred.make<void>(),
        calls: yield* Ref.make(0),
      }
      const { kernel, profilesRoot } = yield* accountsKernel({
        accounts: { cliTimeoutMs: 10_000, refreshIntervalMs: 20, refreshRemote: true },
        plugins: [answeringWorker(signals)],
      })
      yield* kernel.invoke(accountsAdd, { id: 'opencode-r', kind: 'opencode', host: 'worker-1', profileDir: `${profilesRoot}-worker/opencode-r` })
      // The test never calls accounts.refresh: only the sweep can reach the worker, and a timeout fails the case.
      yield* Deferred.await(signals.asked).pipe(Effect.timeout('5 seconds'))
      yield* Deferred.await(signals.remoteSettled).pipe(Effect.timeout('5 seconds'))
      const [stored] = yield* kernel.invoke(accountsList, {})
      assert.strictEqual(stored?.quota?.state, 'known', "the background sweep reads a remote account's quota, not only a local one")
      assert.deepStrictEqual(windowsOf(stored?.quota), [
        ['rolling', 25],
        ['weekly', 50],
        ['monthly', 10],
      ])
    }),
  )

  it.live('never reaches a remote worker from the background sweep by default', () =>
    Effect.gen(function* () {
      const signals: WorkerSignals = {
        asked: yield* Deferred.make<void>(),
        remoteSettled: yield* Deferred.make<void>(),
        localSettled: yield* Deferred.make<void>(),
        calls: yield* Ref.make(0),
      }
      const { kernel, profilesRoot } = yield* accountsKernel({ accounts: { cliTimeoutMs: 10_000, refreshIntervalMs: 20 }, plugins: [answeringWorker(signals)] })
      yield* kernel.invoke(accountsAdd, { id: 'opencode-r', kind: 'opencode', host: 'worker-1', profileDir: `${profilesRoot}-worker/opencode-r` })
      // Wait for the first sweep, which runs on this machine: the remote account must not be read by it.
      yield* Deferred.await(signals.localSettled).pipe(Effect.timeout('5 seconds'))
      assert.strictEqual(yield* Ref.get(signals.calls), 0, 'a sweep that did not opt in never spends a worker round trip')
    }),
  )
})
