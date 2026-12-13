import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, type PlatformError, Path, Stream } from 'effect'
import { leftoversList, leftoversOwn, leftoversRemove } from '../src/contracts.ts'
import { leftoversPlugin } from '../src/index.ts'

/**
 * What counts as proof that a recorded pid is still the process the record started: the whole command line the
 * operating system reports, matched exactly, and nothing less. Two real children whose command lines overlap (the shorter
 * is a prefix of the longer, both captured by `ps` the same way removal reads them) are the cheapest pair that tells an
 * exact match from a partial one in both directions — a record holding the shorter line pointing at the longer child, and
 * the reverse. Neither may be signalled; only the record holding the child's own full line may stop it, and it stops that
 * one alone. Refusal text names the pid and the record, never the argv it refused on.
 */

// Prints one line once it is running, so a test knows the command line `ps` reports is already set, then idles.
const sleeper = "process.stdout.write('ready\\n')\nsetInterval(() => {}, 1000)\n"

/** A temporary installation home, plus one long-running script both children run with different arguments. */
const fixture = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectory({ prefix: 'notrecode-leftovers-proof-' })
    const home = path.join(dir, 'home')
    yield* fs.makeDirectory(home, { recursive: true })
    const script = path.join(dir, 'sleeper.mjs')
    yield* fs.writeFileString(script, sleeper)

    return { dir, home, script, fs, path }
  })

/** The command line the operating system reports for `pid`, read exactly as removal reads it: the same `ps -ww` query. */
const commandOf = (pid: number) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const text = yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(ChildProcess.make('ps', ['-p', String(pid), '-ww', '-o', 'command='], { stdin: 'ignore' }))
        return yield* Stream.mkString(Stream.decodeText(handle.stdout))
      }),
    )

    return text.trim()
  })

/** Waits until the pid is gone, so a claim that only the recorded child was stopped rests on the signal, not a pause. */
const waitDead = (pid: number) =>
  Effect.gen(function* () {
    const loop = (left: number): Effect.Effect<string, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner> =>
      Effect.gen(function* () {
        const command = yield* commandOf(pid)
        if (command === '' || left <= 0) return command
        // oxlint-disable-next-line notrecode/no-wall-clock-in-tests -- polling a signalled pid, an OS state no signal reaches this process
        yield* Effect.sleep('20 millis')
        return yield* loop(left - 1)
      })
    return yield* loop(250)
  })

/** A detached child this test owns; the caller stops it in a finalizer. */
const child = (script: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const handle = yield* spawner.spawn(
      ChildProcess.make(globalThis.process.execPath, [script, ...args], { detached: true, stdin: 'ignore', stderr: 'ignore' }),
    )
    // The child's own first line is the readiness signal: by the time it is written, `ps` reports its full command line.
    yield* Stream.runHead(Stream.decodeText(handle.stdout))

    return Number(handle.pid)
  })

/** Kills a child this test started, by pid, and never by pattern. */
const reap = (pid: number) =>
  Effect.sync(() => {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // already gone
    }
  })

const kernelWith = (home: string) => makeKernel([leftoversPlugin({ home, olderThanDays: 0 })]).pipe(Effect.provide(NodeServices.layer))

/** A test owner whose pid is dead: the record is a leftover nobody comes back for, so removal is its own proof test. */
const goneOwner = { thread: null, by: null, test: true, pid: 999_981, since: 0 }

const record = (input: { readonly kernel: KernelShape; readonly key: string; readonly pid: number | null; readonly command: string | null }) =>
  input.kernel.invoke(leftoversOwn, {
    kind: 'server',
    key: input.key,
    title: input.key,
    detail: 'a dev server this test started',
    owner: goneOwner,
    pid: input.pid,
    command: input.command,
  })

describe('the proof removal takes that a pid is the recorded process', () => {
  it.live(
    'refuses a partial command match in both directions and reaps only the exact full command',
    () =>
      Effect.gen(function* () {
        const { home, script, dir, fs } = yield* fixture()
        const shortPid = yield* child(script, ['one'])
        const longPid = yield* child(script, ['one', 'two'])
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const shortCommand = yield* commandOf(shortPid)
            const longCommand = yield* commandOf(longPid)
            // The pair is only a witness if their command lines overlap: the shorter is wholly inside the longer.
            assert.isAbove(shortCommand.length, 0)
            assert.notStrictEqual(shortCommand, longCommand)
            assert.isTrue(longCommand.includes(shortCommand), `${longCommand} should contain ${shortCommand}`)

            const kernel = yield* kernelWith(home)
            // Both directions of partial evidence: each record points at a child whose line merely contains (or is
            // contained by) the line it recorded.
            yield* record({ kernel, key: 'partial-long', pid: longPid, command: shortCommand })
            yield* record({ kernel, key: 'partial-short', pid: shortPid, command: longCommand })
            yield* record({ kernel, key: 'exact', pid: shortPid, command: shortCommand })
            assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['owned'] })).items.map(entry => entry.id).sort(), [
              'owned:server/exact',
              'owned:server/partial-long',
              'owned:server/partial-short',
            ])

            // Partial evidence is not proof: both refusals leave their pid running and their row in the ledger.
            const refused = yield* kernel.invoke(leftoversRemove, {
              ids: ['owned:server/partial-long', 'owned:server/partial-short'],
              confirm: true,
            })
            const [long, short] = refused.outcomes
            assert.deepStrictEqual(
              refused.outcomes.map(outcome => [outcome.id, outcome.removed]),
              [
                ['owned:server/partial-long', false],
                ['owned:server/partial-short', false],
              ],
            )
            assert.include(long?.message ?? '', `Pid ${longPid}`)
            assert.include(long?.message ?? '', 'owned:server/partial-long')
            assert.include(long?.message ?? '', 'nothing was signalled')
            assert.include(short?.message ?? '', `Pid ${shortPid}`)
            assert.include(short?.message ?? '', 'owned:server/partial-short')
            assert.include(short?.message ?? '', 'nothing was signalled')
            // The refusal names what it checked, never the argv it read: no command text reaches a caller or a log.
            for (const message of [long?.message ?? '', short?.message ?? '']) {
              assert.notInclude(message, script)
              assert.notInclude(message, 'sleeper.mjs')
            }
            assert.notStrictEqual(yield* commandOf(longPid), '', 'the longer-command child still runs')
            assert.notStrictEqual(yield* commandOf(shortPid), '', 'the shorter-command child still runs')
            assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['owned'] })).items.length, 3)

            // The full line the record captured at start is proof, and it stops that child alone.
            const reaped = yield* kernel.invoke(leftoversRemove, { ids: ['owned:server/exact'], confirm: true })
            assert.deepStrictEqual(reaped.outcomes, [{ id: 'owned:server/exact', removed: true, message: 'Stopped.' }])
            yield* waitDead(shortPid)
            assert.strictEqual(yield* commandOf(shortPid), '', 'the exact record stopped its own child')
            assert.notStrictEqual(yield* commandOf(longPid), '', 'the sibling with the longer command line is untouched')
            assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['owned'] })).items.map(entry => entry.id).sort(), [
              'owned:server/partial-long',
              'owned:server/partial-short',
            ])
          }),
          Effect.gen(function* () {
            yield* reap(shortPid)
            yield* reap(longPid)
            yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // Two real children, two `ps` reads per claim and a real ledger: 2–6 s on a loaded machine.
    20_000,
  )

  it.live(
    'declines a pid with no recorded command line, and one that already exited, without guessing a match',
    () =>
      Effect.gen(function* () {
        const { home, script, dir, fs } = yield* fixture()
        const livePid = yield* child(script, ['only'])
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const kernel = yield* kernelWith(home)
            // A pid was recorded but its command line was not: nothing proves what that pid is, so it is listed as
            // blocked and stays, with no fallback that would signal it anyway.
            yield* record({ kernel, key: 'no-proof', pid: livePid, command: null })
            yield* record({ kernel, key: 'retired', pid: 999_982, command: 'next dev --port 3000' })

            assert.deepStrictEqual(
              (yield* kernel.invoke(leftoversList, { kinds: ['owned'] })).items
                .map(entry => [entry.id, entry.removable])
                .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
              [
                ['owned:server/no-proof', false],
                ['owned:server/retired', true],
              ],
            )

            const declined = yield* kernel.invoke(leftoversRemove, { ids: ['owned:server/no-proof'], confirm: true })
            assert.deepStrictEqual(declined.outcomes, [
              {
                id: 'owned:server/no-proof',
                removed: false,
                message: 'This record has neither a pid nor a marked folder: it cannot prove what to remove. Delete the leftover yourself.',
              },
            ])
            assert.notStrictEqual(yield* commandOf(livePid), '', 'the pid with no proof was not signalled')
            assert.deepStrictEqual((yield* kernel.invoke(leftoversList, { kinds: ['owned'] })).items.map(entry => entry.id).sort(), [
              'owned:server/no-proof',
              'owned:server/retired',
            ])

            // A pid that no longer runs needs no match: there is nothing to signal.
            const retired = yield* kernel.invoke(leftoversRemove, { ids: ['owned:server/retired'], confirm: true })
            assert.deepStrictEqual(retired.outcomes, [{ id: 'owned:server/retired', removed: true, message: 'Pid 999982 already exited.' }])
          }),
          Effect.gen(function* () {
            yield* reap(livePid)
            yield* fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore)
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    20_000,
  )
})
