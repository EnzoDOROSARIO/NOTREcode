import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ParsedCommand } from '@notrecode/host'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { processesList, processesLogs, processesShutdown } from '@notrecode/processes/contracts'
import { processesPlugin, processesSupervisorPlugin } from '@notrecode/processes'
import { workspaceRoot } from '@notrecode/tools-core/contracts'
import { ConfigProvider, Deferred, Effect, Fiber, FileSystem, Path, Queue, Schema, type Scope, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { terminalClose, terminalFollow, terminalInput, terminalList, terminalOpen, terminalResize, terminalRun } from '../src/contracts.ts'
import { inputPieces } from '../src/run-in-terminal.ts'
import { terminalPlugin, type TerminalOptions } from '../src/plugin.ts'
import { runCodeBlock } from '../src/ui-metadata.ts'

/** Reads a follow until its output holds `needle`: the shell's own echo is the signal, never a timer. */
const outputUntil = (stream: Stream.Stream<{ readonly _tag: string; readonly text?: string }, unknown>, needle: string) =>
  stream.pipe(
    Stream.scan(
      () => '',
      (seen, event) => seen + (event._tag === 'Output' ? (event.text ?? '') : ''),
    ),
    Stream.takeUntil(seen => seen.includes(needle)),
    Stream.runLast,
  )

/** A shell that waits for the gate file before it starts bash: no prompt until the test opens it. */
const gateShell = '[ -f ./wait-for-gate ] && while [ ! -f ./gate ]; do sleep 0.05; done; exec bash --noprofile --norc -i'

/** What a follow says Run in terminal waits for in a terminal, in order. */
const followWaiting = (kernel: KernelShape, name: string) =>
  Effect.gen(function* () {
    const values = yield* Queue.unbounded<'prompt' | 'interrupt' | null>()
    yield* Effect.forkScoped(
      kernel.stream(terminalFollow, { name }).pipe(Stream.runForEach(event => (event._tag === 'Waiting' ? Queue.offer(values, event.until) : Effect.void))),
    )

    return values
  })

/** The shared scratch home, a real kernel and its shutdown around the newer Run in terminal cases. */
const withTerminalRun = (
  options: TerminalOptions | ((root: string) => TerminalOptions),
  body: (tools: {
    readonly kernel: KernelShape
    readonly fs: FileSystem.FileSystem
    readonly path: Path.Path
    readonly root: string
  }) => Effect.Effect<void, unknown, Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
    const chosen = typeof options === 'function' ? options(root) : options
    const kernel = yield* makeKernel([
      processesPlugin({ home }),
      processesSupervisorPlugin({ home }),
      terminalPlugin({ followPollMs: 10, shell: 'exec bash --noprofile --norc -i', ...chosen }),
    ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
    yield* Effect.ensuring(body({ kernel, fs, path, root }), kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Both full-screen cases: the start file's program must receive no byte, and the press ends with the not-sent notice. */
const fullScreenBody =
  (
    writeStartFile: (tools: {
      readonly fs: FileSystem.FileSystem
      readonly path: Path.Path
      readonly root: string
      readonly received: string
    }) => Effect.Effect<void, unknown>,
  ) =>
  ({ kernel, fs, path, root }: { readonly kernel: KernelShape; readonly fs: FileSystem.FileSystem; readonly path: Path.Path; readonly root: string }) =>
    Effect.gen(function* () {
      const received = path.join(root, 'received')
      yield* writeStartFile({ fs, path, root, received })
      const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "screen $((6*7))"', open: [] })
      const seen = String(
        yield* kernel.stream(terminalFollow, { name: run.name }).pipe(
          Stream.scan(
            () => '',
            (all, event) => all + (event._tag === 'Output' ? (event.text ?? '') : ''),
          ),
          Stream.takeUntil(all => all.includes('screen-start') && all.includes('paste the command here')),
          Stream.runLast,
        ),
      )
      assert.include(seen, 'screen-start')
      assert.include(seen, 'No command was sent')
      assert.notInclude(seen, 'screen 42')
      const bytes = yield* fs.readFileString(received).pipe(Effect.orElseSucceed(() => ''))
      assert.strictEqual(bytes, '')
    })

describe('terminal on a real supervisor', () => {
  it.live(
    'opens a shell for a panel key, types into it, follows its screen, finds it again by key and closes it',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-cwd-' })
        const kernel = yield* makeKernel([processesPlugin({ home }), processesSupervisorPlugin({ home }), terminalPlugin({ followPollMs: 10 })])
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const opened = yield* kernel.invoke(terminalOpen, { key: 'p7', cwd, size: { cols: 90, rows: 20 } })
            assert.strictEqual(opened.name, 'terminal:here:p7')
            assert.strictEqual(opened.status, 'running')
            yield* kernel.invoke(terminalInput, { name: opened.name, data: 'echo "hello $((6*7))"\r' })
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: opened.name }), 'hello 42')
            assert.include(String(seen), 'hello 42')

            // A reload opens the same key again: the running shell comes back, not a second one.
            const again = yield* kernel.invoke(terminalOpen, { key: 'p7', cwd, size: { cols: 90, rows: 20 } })
            assert.strictEqual(again.pid, opened.pid)
            assert.deepStrictEqual(
              (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
              ['terminal:here:p7'],
            )
            // It is a process like any other.
            assert.isTrue((yield* kernel.invoke(processesList, {})).some(record => record.name === opened.name && record.terminal))

            const closed = yield* kernel.invoke(terminalClose, { name: opened.name })
            assert.strictEqual(closed.status, 'stopped')
            const ended = yield* kernel.stream(terminalFollow, { name: opened.name, from: 0 }).pipe(
              Stream.filter(event => event._tag === 'Ended'),
              Stream.runHead,
            )
            assert.strictEqual(ended._tag === 'Some' && ended.value._tag === 'Ended' ? ended.value.status : '', 'stopped')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // A setup step's Run: the command is the terminal's own process, so its end and its exit code are the answer. Nothing
  // reads a prompt or an echo.
  it.live(
    'runs a command as its own process, and ends with its exit code: at once, after two seconds, or stopped by the person',
    () =>
      withTerminalRun({}, ({ kernel, fs, path, root }) =>
        Effect.gen(function* () {
          const size = { cols: 80, rows: 24 }
          const endOf = (name: string) =>
            kernel.stream(terminalFollow, { name }).pipe(
              Stream.filter(event => event._tag === 'Ended'),
              Stream.runHead,
              Effect.map(event =>
                event._tag === 'Some' && event.value._tag === 'Ended' ? { status: event.value.status, exitCode: event.value.exitCode } : null,
              ),
            )

          const failed = yield* kernel.invoke(terminalOpen, { key: 'fails', cwd: root, size, command: "echo 'no such package'; exit 3" })
          assert.deepStrictEqual(yield* endOf(failed.name), { status: 'failed', exitCode: 3 })
          // Over before anyone looked: its output is still there to read.
          assert.include((yield* kernel.invoke(processesLogs, { name: failed.name, tail: 20 })).text, 'no such package')

          const marker = path.join(root, "it's done")
          const slow = yield* kernel.invoke(terminalOpen, { key: 'slow', cwd: root, size, command: `sleep 2; touch "${marker}"` })
          assert.deepStrictEqual(yield* endOf(slow.name), { status: 'exited', exitCode: 0 })
          assert.isTrue(yield* fs.exists(marker), 'the end came after the command’s last act')

          const stopped = yield* kernel.invoke(terminalOpen, { key: 'stopped', cwd: root, size, command: 'echo ready; exec sleep 600' })
          yield* outputUntil(kernel.stream(terminalFollow, { name: stopped.name }), 'ready')
          yield* kernel.invoke(terminalInput, { name: stopped.name, data: '\u0003' })
          // Ctrl+C is not a success: a signal leaves no exit code.
          assert.deepStrictEqual(yield* endOf(stopped.name), { status: 'lost', exitCode: null })

          const closed = yield* kernel.invoke(terminalOpen, { key: 'closed', cwd: root, size, command: 'exec sleep 600' })
          yield* kernel.invoke(terminalClose, { name: closed.name })
          assert.deepStrictEqual(yield* endOf(closed.name), { status: 'stopped', exitCode: null })
        }),
      ),
    30_000,
  )

  it.live(
    'opens in the person’s home when the installation has no project for the thread',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const personHome = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-person-' }))
        // What the workspace plugin answers on an installation without a project: a defect, `workspace.root` has no typed error.
        const noProject = definePlugin({
          id: 'no-project',
          version: '0.0.0',
          operations: [workspaceRoot],
          setup: Effect.succeed([
            contribute(workspaceRoot).impl({ name: 'missing', strength: 'default', run: () => Effect.die(new Error('no workspace for this thread')) }),
          ]),
        })
        const kernel = yield* makeKernel([noProject, processesPlugin({ home }), processesSupervisorPlugin({ home }), terminalPlugin()]).pipe(
          Effect.provide(ConfigProvider.layerAdd(ConfigProvider.fromUnknown({ HOME: personHome }), { asPrimary: true })),
        )
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const opened = yield* kernel.invoke(terminalOpen, { key: 'p1', size: { cols: 80, rows: 24 } })
            assert.strictEqual(opened.cwd, personHome)
            yield* kernel.invoke(terminalClose, { name: opened.name })
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // Run in terminal (owner, 2026-12-24). A bash without rc files: its prompt and its line editor are the same everywhere.
  it.live(
    'runs code in the first open terminal at its prompt, and in a new one when each runs something',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        // No project resolves here, so a thread's terminals start in the person's home: this folder.
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        yield* fs.makeDirectory(path.join(root, "it's an app"))
        const plugins = [
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, shell: 'exec bash --noprofile --norc -i' }),
        ]
        const kernel = yield* makeKernel(plugins).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const size = { cols: 200, rows: 20 }
        const screen = (name: string, needle: string) => outputUntil(kernel.stream(terminalFollow, { name }), needle)
        const run = (text: string, open: ReadonlyArray<string>, folder?: string) =>
          kernel.invoke(terminalRun, { thread: 't1', text, open, ...(folder === undefined ? {} : { folder }) })
        yield* Effect.ensuring(
          Effect.gen(function* () {
            // Pressed while the shell still starts: it is waited for, not taken for busy.
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
            assert.strictEqual((yield* run('echo "first $((6*7))"', ['a'])).name, a.name)
            yield* screen(a.name, 'first 42')

            // A half-typed line and an open quote are dropped, never joined to the code.
            yield* kernel.invoke(terminalInput, { name: a.name, data: 'echo "half\rtyped' })
            yield* screen(a.name, 'typed')
            assert.strictEqual((yield* run('echo "second $((6*8))"\necho "third $((6*9))"', ['a'])).key, 'a')
            assert.include(String(yield* screen(a.name, 'third 54')), 'second 48')

            // A script runs in its own folder, wherever the terminal is by now.
            yield* kernel.invoke(terminalInput, { name: a.name, data: 'cd / && echo "moved $((6*3))"\r' })
            yield* screen(a.name, 'moved 18')
            assert.strictEqual((yield* run('echo "in $PWD."', ['a'], "it's an app")).key, 'a')
            yield* screen(a.name, `in ${root}/it's an app.`)

            // Two different presses at once never share a prompt: `cat > /dev/null` holds the terminal it went to.
            const both = yield* Effect.all([run('cat', ['a']), run('cat > /dev/null', ['a'])], { concurrency: 2 })
            assert.strictEqual(both.filter(each => each.key === 'a').length, 1)
            const other = both.find(each => each.key !== 'a')?.key ?? ''

            // Both run `cat` now: a new terminal. With a free one further down the list, that one.
            const fresh = yield* run('echo "fourth $((6*10))"', ['a', other])
            assert.notInclude(['a', other], fresh.key)
            assert.strictEqual(fresh.cwd, root)
            yield* screen(fresh.name, 'fourth 60')
            assert.strictEqual((yield* run('read answer', ['a', other, fresh.key])).key, fresh.key)
            // `read` is the shell's own: no process holds the foreground, and still it is not at its prompt.
            const last = yield* run('echo "fifth $((6*11))"', [fresh.key, 'gone'])
            assert.notStrictEqual(last.key, fresh.key)
            yield* screen(last.name, 'fifth 66')
            assert.notInclude(String(yield* screen(a.name, 'cat')), 'fourth', 'a busy terminal was never typed into')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Five shells start and stop on a real supervisor.
    60_000,
  )

  it.live(
    'Run in terminal waits for a terminal whose code is still on its way',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const first = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "first $((6*7))"', open: [] })
            const second = yield* kernel.invoke(terminalRun, {
              thread: 't1',
              text: 'echo "second $((6*8))"',
              open: [first.key],
            })
            assert.strictEqual(second.key, first.key)
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: first.name }), 'second 48')
            assert.include(String(seen), 'first 42')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // The run's own prompt check comes after its echo settles; a person quicker than that starts their next command first.
  it.live(
    'Run in terminal opens a new terminal for the same code once the person started their next command there',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, startupMs: 2_000, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size: { cols: 200, rows: 20 } })
            let at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            at = yield* cursorOf(a.name)
            const text = 'echo "ran $((6*7))"'
            const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
            assert.strictEqual(first.key, 'a')
            // The run answers once its keys are typed; the person's own command goes in before any prompt check of the run.
            yield* kernel.invoke(terminalInput, { name: a.name, data: 'cat\r' })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'ran 42')
            const again = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
            assert.notStrictEqual(again.key, 'a', 'the finished run must not be joined: a busy terminal leaves the code to a new one')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: again.name }), 'ran 42')
            assert.include(String(seen), 'ran 42')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // An Enter that answers the block's own question is no new command: the run goes on, and the same press still joins it.
  it.live(
    'Run in terminal joins a run that goes on after the person answered its question with Enter',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, startupMs: 2_000, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size: { cols: 200, rows: 20 } })
            let at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            at = yield* cursorOf(a.name)
            const text = 'read -r first; echo "got $first $((6*7))"; read -r second; echo "done $second $((6*8))"'
            const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
            assert.strictEqual(first.key, 'a')
            yield* kernel.invoke(terminalInput, { name: a.name, data: 'yes\r' })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'got yes 42')
            const again = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
            assert.strictEqual(again.key, 'a', 'the run still waits for its second answer: the same press joins it')
            yield* kernel.invoke(terminalInput, { name: a.name, data: 'end\r' })
            const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'done end 48'))
            assert.strictEqual(seen.split('read -r first').length - 1, 1, 'the code was typed once')
            const shells = (yield* kernel.invoke(terminalList, { thread: 't1' })).filter(each => each.status === 'running')
            assert.deepStrictEqual(
              shells.map(each => each.name),
              [a.name],
              'no second terminal opened',
            )
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // A new terminal stands at its prompt while Run still waits for the page's width: an Enter the person presses there
  // starts nothing of theirs, so the run still goes on and the same press joins it.
  it.live(
    'Run in terminal joins its run when the person presses Enter in the new tab before the code is typed',
    () =>
      withTerminalRun({ sizedWaitMs: 60_000 }, ({ kernel }) =>
        Effect.gen(function* () {
          const text = 'echo "ran $((6*7))"'
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', key: 'early', text, open: [] })
          assert.strictEqual(first.key, 'early')
          const cursorOf = Effect.map(kernel.invoke(processesLogs, { name: first.name, tail: 1 }), logs => logs.cursor)
          yield* outputUntil(kernel.stream(terminalFollow, { name: first.name }), '$ ')
          const beforeEnter = yield* cursorOf
          yield* kernel.invoke(terminalInput, { name: first.name, data: '\r' })
          yield* outputUntil(kernel.stream(terminalFollow, { name: first.name, from: beforeEnter }), '$ ')
          const again = yield* kernel.invoke(terminalRun, { thread: 't1', key: 'early', text, open: [] })
          assert.strictEqual(again.name, first.name)
          // The page's width lets the code go out; the person's next command comes after anything Run typed.
          yield* kernel.invoke(terminalResize, { name: first.name, size: { cols: 120, rows: 20 } })
          yield* outputUntil(kernel.stream(terminalFollow, { name: first.name }), 'ran 42')
          yield* kernel.invoke(terminalInput, { name: first.name, data: 'echo "end $((1+1))"\r' })
          const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: first.name }), 'end 2'))
          assert.strictEqual(seen.split('ran 42').length - 1, 1, 'the code runs once')
          assert.deepStrictEqual(
            (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
            [first.name],
          )
        }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal keeps one lock per thread while another thread waits for a taken terminal',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const fast = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-fast-' }))
        // t1's shells start here, where the marker file makes them wait for the gate; t2's start in `fast`, without it.
        yield* fs.writeFileString(path.join(root, 'wait-for-gate'), '')
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({
            followPollMs: 10,
            startupMs: 30_000,
            shell: `[ -f ./wait-for-gate ] && while [ ! -f ./gate ]; do sleep 0.05; done; exec bash --noprofile --norc -i`,
          }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const size = { cols: 200, rows: 20 }
            const idle = yield* kernel.invoke(terminalOpen, { thread: 't2', key: 'idle', cwd: fast, size })
            yield* kernel.invoke(terminalRun, { thread: 't2', text: 'echo "t2ready $((6*7))"', open: ['idle'] })
            yield* outputUntil(kernel.stream(terminalFollow, { name: idle.name }), 't2ready 42')
            const first = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'cat', open: [] })
            const order: Array<string> = []
            const t1Answered = yield* Deferred.make<void>()
            const t1Started = yield* Deferred.make<void>()
            const t1 = yield* Effect.forkScoped(
              Deferred.succeed(t1Started, undefined).pipe(
                Effect.andThen(kernel.invoke(terminalRun, { thread: 't1', text: 'echo "t1 $((6*8))"', open: [first.key] })),
                Effect.tap(() => Effect.sync(() => order.push('t1'))),
                Effect.tap(() => Deferred.succeed(t1Answered, undefined)),
              ),
            )
            yield* Deferred.await(t1Started)
            yield* Effect.yieldNow
            const t2Done = yield* kernel
              .invoke(terminalRun, { thread: 't2', text: 'echo "t2 $((6*9))"', open: ['idle'] })
              .pipe(Effect.tap(() => Effect.sync(() => order.push('t2'))))
            assert.isFalse(yield* Deferred.isDone(t1Answered))
            yield* fs.writeFileString(path.join(root, 'gate'), '')
            const t1Done = yield* Fiber.join(t1)
            assert.deepStrictEqual(order, ['t2', 't1'])
            assert.notStrictEqual(t1Done.key, first.key)
            assert.strictEqual(t2Done.key, 'idle')
            yield* outputUntil(kernel.stream(terminalFollow, { name: t1Done.name }), 't1 48')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // startupMs is 30 s so no deadline ends the gate wait; this limit sits above it.
    60_000,
  )

  it.live(
    'Run in terminal leaves a reused terminal whose Ctrl+C wait failed and opens a new one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, startupMs: 3_000, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const size = { cols: 200, rows: 20 }
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
            let at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, {
              name: a.name,
              data: `set +m; trap 'sleep 60' INT; echo "armed $((6*7))"\r`,
            })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "new $((6*8))"', open: ['a'] })
            assert.notStrictEqual(second.key, 'a')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: second.name }), 'new 48')
            assert.include(String(seen), 'new 48')
            // Closing the terminal ends its trap's `sleep 60` too.
            const closed = yield* kernel.invoke(terminalClose, { name: a.name })
            assert.strictEqual(closed.status, 'stopped')
            const ended = yield* kernel.stream(terminalFollow, { name: a.name }).pipe(
              Stream.filter(event => event._tag === 'Ended'),
              Stream.runHead,
            )
            assert.strictEqual(ended._tag === 'Some' && ended.value._tag === 'Ended' ? ended.value.status : '', 'stopped')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'Run in terminal accepts a silent Ctrl+C from a fish at its prompt',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const bin = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-fish-' })
        const fish = path.join(bin, 'fish')
        // bash under the name fish: fish is not installed here, and only the name plus its prompt modes are read.
        yield* fs.symlink('/bin/bash', fish)
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, startupMs: 60_000, shell: `exec '${fish}' --noprofile --norc -i` }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const size = { cols: 200, rows: 20 }
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
            assert.notStrictEqual(a.pid, null)
            const at = yield* cursorOf(a.name)
            // Silent Ctrl+C: no signal and readline stays silent, so the log does not grow at all.
            yield* kernel.invoke(terminalInput, {
              name: a.name,
              data: `stty intr ""; bind 'set bell-style none'; PS1="P$(printf '>') "; echo "ready $((6*7))"\r`,
            })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            const comm = yield* spawner.string(ParsedCommand.make('ps', ['-p', String(a.pid), '-o', 'comm=']))
            assert.match(comm.trim(), /(?:^|\/)fish$/u)
            const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "quiet $((6*7))"', open: ['a'] })
            assert.strictEqual(second.key, 'a')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'quiet 42')
            assert.include(String(seen), 'quiet 42')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'Run in terminal requires another shell to print something after Ctrl+C',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, startupMs: 600, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const size = { cols: 200, rows: 20 }
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
            const at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, {
              name: a.name,
              data: `stty intr ""; bind 'set bell-style none'; PS1="P$(printf '>') "; echo "ready $((6*7))"\r`,
            })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "fresh $((6*8))"', open: ['a'] })
            assert.notStrictEqual(second.key, 'a')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: second.name }), 'fresh 48')
            assert.include(String(seen), 'fresh 48')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'Run in terminal types into an idle shell whose background job never stops printing',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, startupMs: 600, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const size = { cols: 200, rows: 20 }
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
            const at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, {
              name: a.name,
              data: `while [ ! -f ./stop ]; do printf .; done & PS1="P$(printf '>') "; echo "loop $((6*7))"\r`,
            })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            const before = yield* cursorOf(a.name)
            const result = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "typed $((6*8))"', open: ['a'] })
            assert.strictEqual(result.key, 'a')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: before }), 'typed 48')
            assert.include(String(seen), 'typed 48')
            // End the printing job in the test, then the terminal.
            const beforeClose = yield* cursorOf(a.name)
            yield* fs.writeFileString(path.join(root, 'stop'), '')
            yield* kernel.invoke(terminalInput, { name: a.name, data: 'echo "ended $((6*9))"\r' })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: beforeClose }), 'ended 54')
            const closed = yield* kernel.invoke(terminalClose, { name: a.name })
            assert.strictEqual(closed.status, 'stopped')
            const ended = yield* kernel.stream(terminalFollow, { name: a.name }).pipe(
              Stream.filter(event => event._tag === 'Ended'),
              Stream.runHead,
            )
            assert.strictEqual(ended._tag === 'Some' && ended.value._tag === 'Ended' ? ended.value.status : '', 'stopped')
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'Run in terminal resolves an absolute folder as it is',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-absolute-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size: { cols: 200, rows: 20 } })
            const run = yield* kernel.invoke(terminalRun, {
              thread: 't1',
              text: 'echo "folder-ok $PWD"',
              open: ['a'],
              folder,
            })
            assert.strictEqual(run.key, 'a')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), `folder-ok ${folder}`)
            assert.include(String(seen), `folder-ok ${folder}`)
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  // What a code block sends: its own declaration, its templates filled as the page fills them (owner ask ^ekhmzxqr).
  it.live(
    'Run in terminal runs a code block at the thread’s workspace root, wherever its shell moved to',
    () =>
      withTerminalRun({}, ({ kernel, root }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          /** A press on the block's button: its declared input with the page's facts, and the open terminal's key. */
          const asPressed = (text: string) =>
            Schema.decodeUnknownSync(terminalRun.input)(
              Object.fromEntries([
                ...Object.entries(runCodeBlock.input).map(
                  ([key, value]) => [key, typeof value === 'string' ? value.replaceAll('{threadId}', 't1').replaceAll('{text}', text) : value] as const,
                ),
                ['open', ['a']],
              ]),
            )
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: 'cd / && echo "moved $((6*3))"\r' })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'moved 18')
          const run = yield* kernel.invoke(terminalRun, asPressed('echo "root $PWD"'))
          assert.strictEqual(run.key, 'a')
          const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), `root ${root}`)
          assert.include(String(seen), `root ${root}`)

          // A block that opens with an empty line and a note still runs its command at the root, and the shell takes the
          // next press after it.
          const noted = yield* kernel.invoke(terminalRun, asPressed('\n# a note about it\necho "noted $PWD"'))
          assert.strictEqual(noted.key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), `noted ${root}`)

          // A background job is the block's first line: bash would put a `cd … && … &` list in the background whole, and
          // the lines after it would run in the folder the shell was in.
          const away = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: 'cd / && echo "away $((6*3))"\r' })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: away }), 'away 18')
          const background = yield* kernel.invoke(terminalRun, asPressed('sleep 1 &\necho "after-bg $PWD"'))
          assert.strictEqual(background.key, 'a')
          const afterBackground = String(yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'after-bg '))
          assert.include(afterBackground, `after-bg ${root}`)
        }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal refuses a folder that is not a directory before opening a terminal or typing',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, shell: 'exec bash --noprofile --norc -i' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size: { cols: 200, rows: 20 } })
            const at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            const before = yield* kernel.invoke(processesLogs, { name: a.name, tail: 1 })
            yield* fs.writeFileString(path.join(root, 'not-a-folder'), 'file')
            const missing = 'missing-folder'
            for (const folder of [missing, 'not-a-folder']) {
              const refused = yield* Effect.flip(
                kernel.invoke(terminalRun, {
                  thread: 't1',
                  text: 'echo "escaped $((6*7))"',
                  open: ['a'],
                  folder,
                }),
              )
              assert.strictEqual(refused._tag, 'TerminalRefused')
              if (refused._tag === 'TerminalRefused') {
                assert.include(refused.message, path.join(root, folder))
                assert.include(refused.hint, 'folder')
              }
            }
            const after = yield* kernel.invoke(processesLogs, { name: a.name, tail: 1 })
            assert.strictEqual(after.cursor, before.cursor)
            assert.strictEqual(after.text, before.text)
            assert.deepStrictEqual(
              (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
              [a.name],
            )
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live('a startup reader never receives the command when the prompt check fails', () =>
    withTerminalRun({ newShellMs: 200, shell: 'stty raw -echo; exec cat' }, ({ kernel }) =>
      Effect.gen(function* () {
        const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'unexpected-input', open: [] })
        const seen = yield* kernel.stream(terminalFollow, { name: run.name }).pipe(
          Stream.scan(
            () => '',
            (text, event) => text + (event._tag === 'Output' ? event.text : ''),
          ),
          Stream.takeUntil(text => text.includes('unexpected-input') || text.includes('paste the command here')),
          Stream.runLast,
        )
        assert.notInclude(String(seen), 'unexpected-input')
        assert.include(String(seen), 'No command was sent')
      }),
    ),
  )

  it.live(
    'a new terminal whose shell is nu gets the code at its prompt',
    () =>
      // bash under the name `nu`: what is checked is the name in the process table and the terminal's modes.
      withTerminalRun(
        root => ({ shell: `exec '${root}/nu' --noprofile --norc -i` }),
        ({ kernel, fs, path, root }) =>
          Effect.gen(function* () {
            yield* fs.symlink('/bin/bash', path.join(root, 'nu'))
            const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "nu $((6*8))"', open: [] })
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'nu 48')
            assert.include(String(seen), 'nu 48')
          }),
      ),
    30_000,
  )

  it.live(
    'Terminal input delivers pieces over 65,536 characters in order without splitting a surrogate pair',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const home = yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-home-' })
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: 'terminal-root-' }))
        const folder = `big-${'x'.repeat(80)}`
        const folderPath = path.join(root, folder)
        yield* fs.makeDirectory(folderPath)
        // Raw `cat` echoes the keys back byte for byte, fast enough for a 65k line, unlike an interactive line editor.
        const kernel = yield* makeKernel([
          processesPlugin({ home }),
          processesSupervisorPlugin({ home }),
          terminalPlugin({ followPollMs: 10, shell: 'stty raw -echo; echo raw-ready; exec cat' }),
        ]).pipe(Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: root }))))
        yield* Effect.ensuring(
          Effect.gen(function* () {
            const prefix = `cd '${folderPath}' && `
            const before = 'START-'
            const after = '-END-MARK'
            // The high surrogate sits at index 65,535 of the typed text: 65,536 minus the prefix and `START-` before it.
            const fill = 'a'.repeat(65_535 - prefix.length - before.length)
            const text = `${before}${fill}😀${after}`
            assert.isTrue(text.length <= 65_536)
            const run = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'raw', size: { cols: 80, rows: 24 } })
            yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'raw-ready')
            for (const data of inputPieces(prefix + text)) yield* kernel.invoke(terminalInput, { name: run.name, data })
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'END-MARK')
            assert.include(String(seen), `${prefix}${text}`)
          }),
          kernel.invoke(processesShutdown, { confirm: true }).pipe(Effect.ignore),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    30_000,
  )

  it.live(
    'Run in terminal takes an idle terminal while an earlier starting one waits for a gate file',
    () =>
      withTerminalRun(
        // Far above this test's limit: a pick that waits on the starting shell fails instead of passing after a wait.
        { startupMs: 60_000, shell: `[ -f ./wait-for-gate ] && while [ ! -f ./gate ]; do sleep 0.05; done; exec bash --noprofile --norc -i` },
        ({ kernel, fs, path, root }) =>
          Effect.gen(function* () {
            const size = { cols: 200, rows: 20 }
            const startingDir = path.join(root, 'starting')
            yield* fs.makeDirectory(startingDir)
            yield* fs.writeFileString(path.join(startingDir, 'wait-for-gate'), '')
            const starting = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'starting', cwd: startingDir, size })
            const idle = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'idle', size })
            const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "idle $((6*7))"', open: ['starting', 'idle'] })
            assert.strictEqual(run.key, 'idle')
            assert.isFalse(yield* fs.exists(path.join(startingDir, 'gate')))
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: idle.name }), 'idle 42')
            assert.include(String(seen), 'idle 42')
            yield* kernel.invoke(terminalClose, { name: starting.name })
            yield* kernel.invoke(terminalClose, { name: idle.name })
          }),
      ),
    15_000,
  )

  it.live(
    'Run in terminal keeps a long block from being dropped by a press right behind it',
    () =>
      withTerminalRun({}, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const b = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'b', size })
          assert.strictEqual((yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "ready $((6*7))"', open: ['a'] })).key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'ready 42')
          assert.strictEqual((yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "bready $((6*7))"', open: ['b'] })).key, 'b')
          yield* outputUntil(kernel.stream(terminalFollow, { name: b.name }), 'bready 42')
          const text = `echo "first $((6*7))" #${'x'.repeat(20_000)}`
          assert.isTrue(text.length <= 65_536)
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
          assert.strictEqual(first.key, 'a')
          const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "second $((6*8))"', open: ['a', 'b'] })
          assert.strictEqual(second.key, 'a')
          const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'second 48'))
          assert.include(seen, 'first 42')
          assert.include(seen, 'second 48')
          assert.isBelow(seen.indexOf('first 42'), seen.indexOf('second 48'))
          yield* kernel.invoke(terminalClose, { name: a.name })
          yield* kernel.invoke(terminalClose, { name: b.name })
        }),
      ),
    // The long echo must still exceed echoSettleMs on a fast machine; a loaded one needs room above that.
    60_000,
  )

  it.live(
    'Run in terminal tries the next idle open terminal when one never comes back after Ctrl+C',
    () =>
      withTerminalRun({ startupMs: 3_000 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          let at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
          at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, {
            name: a.name,
            data: `set +m; trap 'sleep 60' INT; echo "armed $((6*7))"\r`,
          })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
          const b = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'b', size })
          assert.strictEqual((yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "bready $((6*7))"', open: ['b'] })).key, 'b')
          yield* outputUntil(kernel.stream(terminalFollow, { name: b.name }), 'bready 42')
          const result = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "second $((6*8))"', open: ['a', 'b'] })
          assert.strictEqual(result.key, 'b')
          yield* outputUntil(kernel.stream(terminalFollow, { name: b.name }), 'second 48')
          assert.deepStrictEqual((yield* kernel.invoke(terminalList, { thread: 't1' })).map(terminal => terminal.name).toSorted(), [a.name, b.name].toSorted())
          yield* kernel.invoke(terminalClose, { name: a.name })
          yield* kernel.invoke(terminalClose, { name: b.name })
        }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal opens a new terminal when the open shell is bash named tmux at its prompt',
    () =>
      withTerminalRun(
        root => ({ startupMs: 3_000, shell: `exec '${root}/tmux' --noprofile --norc -i` }),
        ({ kernel, fs, path, root }) =>
          Effect.gen(function* () {
            yield* fs.symlink('/bin/bash', path.join(root, 'tmux'))
            const size = { cols: 200, rows: 20 }
            const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
            assert.notStrictEqual(a.pid, null)
            const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
            const at = yield* cursorOf(a.name)
            yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
            yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
            // Only the first terminal impersonates tmux. A newly opened one must reach a real shell prompt.
            yield* fs.remove(path.join(root, 'tmux'))
            yield* fs.writeFileString(path.join(root, 'tmux'), '#!/bin/sh\nexec /bin/bash --noprofile --norc -i\n', { mode: 0o755 })
            const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "new $((6*8))"', open: ['a'] })
            assert.notStrictEqual(second.key, 'a')
            const seen = yield* outputUntil(kernel.stream(terminalFollow, { name: second.name }), 'new 48')
            assert.include(String(seen), 'new 48')
            yield* kernel.invoke(terminalClose, { name: a.name })
            yield* kernel.invoke(terminalClose, { name: second.name })
          }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal does not reuse a run-tests terminal opened by someone else',
    () =>
      withTerminalRun({}, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const manual = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'run-tests', size })
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const at = yield* cursorOf(manual.name)
          yield* kernel.invoke(terminalInput, { name: manual.name, data: `PS1="P$(printf '>') "\r` })
          yield* outputUntil(kernel.stream(terminalFollow, { name: manual.name, from: at }), 'P> ')
          const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "new $((6*7))"', open: [] })
          assert.notStrictEqual(run.key, 'run-tests')
          yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'new 42')
          yield* kernel.invoke(terminalClose, { name: manual.name })
          yield* kernel.invoke(terminalClose, { name: run.name })
        }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal opens a new terminal when open is left out after a press with no open terminals',
    () =>
      withTerminalRun({ startupMs: 10_000 }, ({ kernel }) =>
        Effect.gen(function* () {
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "first $((6*7))"', open: [] })
          yield* outputUntil(kernel.stream(terminalFollow, { name: first.name }), 'first 42')
          const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "second $((6*8))"' })
          assert.notStrictEqual(second.key, first.key)
          yield* outputUntil(kernel.stream(terminalFollow, { name: second.name }), 'second 48')
          yield* kernel.invoke(terminalClose, { name: first.name })
          yield* kernel.invoke(terminalClose, { name: second.name })
        }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal frees a printing shell loop after 1 s and uses the next idle terminal',
    () =>
      withTerminalRun({ startupMs: 30_000 }, ({ kernel, fs, path, root }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const b = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'b', size })
          for (const [key, terminal] of [
            ['a', a],
            ['b', b],
          ] as const) {
            assert.strictEqual((yield* kernel.invoke(terminalRun, { thread: 't1', text: `echo "${key}ready $((6*7))"`, open: [key] })).key, key)
            yield* outputUntil(kernel.stream(terminalFollow, { name: terminal.name }), `${key}ready 42`)
          }
          const looping = yield* kernel.invoke(terminalRun, {
            thread: 't1',
            text: 'i=0; while [ ! -f ./stop ]; do echo $((i++)); done',
            open: ['a'],
          })
          assert.strictEqual(looping.key, 'a')
          const second = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "second $((6*8))"', open: ['a', 'b'] })
          assert.strictEqual(second.key, 'b')
          yield* outputUntil(kernel.stream(terminalFollow, { name: b.name }), 'second 48')
          yield* fs.writeFileString(path.join(root, 'stop'), '')
          yield* kernel.invoke(terminalClose, { name: a.name })
          yield* kernel.invoke(terminalClose, { name: b.name })
        }),
      ),
    // Below startupMs: without the fix the pick waits for the printing shell loop until this test's limit.
    20_000,
  )

  it.live(
    'Run in terminal tries at most two open terminals before opening a new one',
    () =>
      withTerminalRun({ startupMs: 600 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const b = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'b', size })
          const c = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'c', size })
          const prompt = (name: string, setup = '') =>
            Effect.gen(function* () {
              const at = yield* cursorOf(name)
              yield* kernel.invoke(terminalInput, {
                name,
                data: `${setup}PS1="P$(printf '>') "; echo "ready $((6*7))"\r`,
              })
              yield* outputUntil(kernel.stream(terminalFollow, { name, from: at }), 'P> ')
            })
          // a and b stay silent on Ctrl+C, so each reuse fails after startupMs; c would print and take the code.
          yield* prompt(a.name, `stty intr ""; bind 'set bell-style none'; `)
          yield* prompt(b.name, `stty intr ""; bind 'set bell-style none'; `)
          yield* prompt(c.name)
          const beforeC = yield* cursorOf(c.name)
          const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "fresh $((6*8))"', open: ['a', 'b', 'c'] })
          assert.notInclude(['a', 'b', 'c'], run.key)
          assert.match(run.key, /^run-/u)
          yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'fresh 48')
          assert.strictEqual(yield* cursorOf(c.name), beforeC)
          for (const name of [a.name, b.name, c.name, run.name]) yield* kernel.invoke(terminalClose, { name })
        }),
      ),
    30_000,
  )

  it.live(
    'a second press of the same code while the shell has no prompt yet answers the first terminal and runs once',
    () =>
      withTerminalRun({ startupMs: 60_000, sizedWaitMs: 100, shell: gateShell }, ({ kernel, fs, path, root }) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(root, 'wait-for-gate'), '')
          const text = 'echo "same $((6*7))"'
          const [first, second] = yield* Effect.all(
            [
              kernel.invoke(terminalRun, { thread: 't1', text, open: [], key: 'one' }),
              kernel.invoke(terminalRun, { thread: 't1', text, open: [], key: 'two' }),
            ],
            { concurrency: 2 },
          )
          assert.strictEqual(second.key, first.key)
          assert.strictEqual(second.pid, first.pid)
          yield* fs.writeFileString(path.join(root, 'gate'), '')
          const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: first.name }), 'same 42'))
          assert.strictEqual(seen.split('same 42').length - 1, 1)
          assert.deepStrictEqual(
            (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
            [first.name],
          )
        }),
      ),
    30_000,
  )

  it.live(
    'the same code pressed again while it still runs brings its terminal forward',
    () =>
      withTerminalRun({ startupMs: 600, sizedWaitMs: 100 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
          const text = 'echo "asks $((6*7))"; read answer'
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
          assert.strictEqual(first.key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'asks 42')
          const again = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: [first.key] })
          assert.strictEqual(again.key, first.key)
          assert.strictEqual(again.pid, first.pid)
          assert.deepStrictEqual(
            (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
            [a.name],
          )
          const beforeAnswer = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: 'x\r' })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: beforeAnswer }), 'P> ')
          const beforeAgain = yield* cursorOf(a.name)
          const rerun = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: [first.key] })
          assert.strictEqual(rerun.key, 'a')
          const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: beforeAgain }), 'asks 42'))
          assert.include(seen, 'asks 42')
          assert.deepStrictEqual(
            (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
            [a.name],
          )
        }),
      ),
    30_000,
  )

  it.live(
    'the same code runs again in a terminal of its own when `open` is left out',
    () =>
      withTerminalRun({ startupMs: 600, sizedWaitMs: 100 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
          const text = 'echo "asks $((6*7))"; read answer'
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
          assert.strictEqual(first.key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'asks 42')
          const second = yield* kernel.invoke(terminalRun, { thread: 't1', text })
          assert.notStrictEqual(second.key, first.key)
          assert.deepStrictEqual((yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name).toSorted(), [a.name, second.name].toSorted())
          assert.include(String(yield* outputUntil(kernel.stream(terminalFollow, { name: second.name }), 'asks 42')), 'asks 42')
          assert.include((yield* kernel.invoke(processesLogs, { name: a.name, tail: 200 })).text, 'asks 42')
        }),
      ),
    30_000,
  )

  it.live(
    'other code still gets a terminal of its own while the first runs',
    () =>
      withTerminalRun({ startupMs: 600, sizedWaitMs: 100 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "asks $((6*7))"; read answer', open: ['a'] })
          assert.strictEqual(first.key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'asks 42')
          const other = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "other $((6*8))"', open: ['a'] })
          assert.notStrictEqual(other.key, 'a')
          assert.include(String(yield* outputUntil(kernel.stream(terminalFollow, { name: other.name }), 'other 48')), 'other 48')
          assert.notInclude((yield* kernel.invoke(processesLogs, { name: a.name, tail: 200 })).text, 'other 48')
          assert.deepStrictEqual((yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name).toSorted(), [a.name, other.name].toSorted())
        }),
      ),
    30_000,
  )

  it.live(
    'follow says it waits for the prompt, then that it is over',
    () =>
      withTerminalRun({ startupMs: 60_000, shell: gateShell }, ({ kernel, fs, path, root }) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(root, 'wait-for-gate'), '')
          const run = yield* kernel.invoke(terminalRun, { thread: 't1', text: 'echo "waited $((6*7))"', open: [] })
          const untils = yield* followWaiting(kernel, run.name)
          assert.strictEqual(yield* Queue.take(untils), 'prompt')
          yield* fs.writeFileString(path.join(root, 'gate'), '')
          assert.strictEqual(yield* Queue.take(untils), null)
          yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'waited 42')
          // A tab can reconnect after the prompt arrived, with its previous waiting line still drawn.
          const reopened = yield* followWaiting(kernel, run.name)
          assert.strictEqual(yield* Queue.take(reopened), null, 'the new follow clears the old waiting line')
        }),
      ),
    30_000,
  )

  it.live(
    'a terminal the page named is typed into at the width the page gave it',
    () =>
      withTerminalRun({ startupMs: 60_000, shell: gateShell }, ({ kernel, fs, path, root }) =>
        Effect.gen(function* () {
          yield* fs.writeFileString(path.join(root, 'wait-for-gate'), '')
          const run = yield* kernel.invoke(terminalRun, { thread: 't1', key: 'wide', text: 'stty size', open: [] })
          assert.strictEqual(run.key, 'wide')
          yield* kernel.invoke(terminalResize, { name: run.name, size: { cols: 132, rows: 20 } })
          yield* fs.writeFileString(path.join(root, 'gate'), '')
          const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), '132'))
          assert.include(seen, '20 132')
        }),
      ),
    30_000,
  )

  it.live(
    'concurrent terminal.open and terminal.run with one key give one shell',
    () =>
      withTerminalRun({ sizedWaitMs: 100 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const [opened, run] = yield* Effect.all(
            [
              kernel.invoke(terminalOpen, { thread: 't1', key: 'shared', size }),
              kernel.invoke(terminalRun, { thread: 't1', key: 'shared', text: 'echo "shared $((6*7))"', open: [] }),
            ],
            { concurrency: 2 },
          )
          assert.strictEqual(run.key, 'shared')
          assert.strictEqual(run.pid, opened.pid)
          assert.deepStrictEqual(
            (yield* kernel.invoke(terminalList, {})).map(terminal => terminal.name),
            ['terminal:t1:shared'],
          )
          assert.include(String(yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'shared 42')), 'shared 42')
        }),
      ),
    30_000,
  )

  it.live(
    'a resize given before terminal.run opens the shell counts for the new terminal',
    () =>
      withTerminalRun({ sizedWaitMs: 60_000 }, ({ kernel }) =>
        Effect.gen(function* () {
          const opened = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'wide', size: { cols: 80, rows: 24 } })
          yield* kernel.invoke(terminalResize, { name: opened.name, size: { cols: 132, rows: 20 } })
          const run = yield* kernel.invoke(terminalRun, { thread: 't1', key: 'wide', text: 'stty size', open: [] })
          assert.strictEqual(run.key, 'wide')
          const seen = String(yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), '132'))
          assert.include(seen, '20 132')
        }),
      ),
    30_000,
  )

  it.live(
    'the same code runs in a new terminal after the terminal it ran in was closed',
    () =>
      withTerminalRun({ startupMs: 600 }, ({ kernel }) =>
        Effect.gen(function* () {
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size: { cols: 200, rows: 20 } })
          const text = 'echo "gone $((6*7))"; read answer'
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
          assert.strictEqual(first.key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'gone 42')
          yield* kernel.invoke(terminalClose, { name: a.name })
          const again = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: [] })
          assert.notStrictEqual(again.key, 'a')
          assert.strictEqual(again.status, 'running')
          assert.include(String(yield* outputUntil(kernel.stream(terminalFollow, { name: again.name }), 'gone 42')), 'gone 42')
        }),
      ),
    30_000,
  )

  it.live(
    'a stale run entry is forgotten once its terminal is back at its prompt, so the same code goes to a new terminal when busy again',
    () =>
      withTerminalRun({ startupMs: 600, followPollMs: 10 }, ({ kernel }) =>
        Effect.gen(function* () {
          const size = { cols: 200, rows: 20 }
          const a = yield* kernel.invoke(terminalOpen, { thread: 't1', key: 'a', size })
          const cursorOf = (name: string) => Effect.map(kernel.invoke(processesLogs, { name, tail: 1 }), logs => logs.cursor)
          const at = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: `PS1="P$(printf '>') "\r` })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: at }), 'P> ')
          const running = yield* Queue.unbounded<ReadonlyArray<string>>()
          yield* Effect.forkScoped(
            kernel
              .stream(terminalFollow, { name: a.name })
              .pipe(Stream.runForEach(event => (event._tag === 'Running' ? Queue.offer(running, event.commands) : Effect.void))),
          )
          const untilRunning = (expected: string): Effect.Effect<void> =>
            Effect.flatMap(Queue.take(running), commands => (commands.join(' ') === expected ? Effect.void : untilRunning(expected)))
          const text = 'echo "asks $((6*7))"; read answer'
          const first = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
          assert.strictEqual(first.key, 'a')
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name }), 'asks 42')
          const beforeAnswer = yield* cursorOf(a.name)
          yield* kernel.invoke(terminalInput, { name: a.name, data: 'x\r' })
          yield* outputUntil(kernel.stream(terminalFollow, { name: a.name, from: beforeAnswer }), 'P> ')
          yield* kernel.invoke(terminalInput, { name: a.name, data: 'cat\r' })
          yield* untilRunning('cat')
          // Back at the prompt: the follow reads no foreground command there and forgets the finished run before saying so.
          yield* kernel.invoke(terminalInput, { name: a.name, data: '\u0003' })
          yield* untilRunning('')
          yield* kernel.invoke(terminalInput, { name: a.name, data: 'cat\r' })
          yield* untilRunning('cat')
          const again = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: ['a'] })
          assert.notStrictEqual(again.key, 'a')
          assert.strictEqual(again.status, 'running')
          assert.include(String(yield* outputUntil(kernel.stream(terminalFollow, { name: again.name }), 'asks 42')), 'asks 42')
        }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal types into a new shell only after its start file opens the gate',
    () =>
      withTerminalRun(
        {
          newShellMs: 10_000,
          shell: `printf 'fake$ '; while [ ! -f ./gate ]; do sleep 0.05; done; exec bash --noprofile --norc -i`,
        },
        ({ kernel, fs, path, root }) =>
          Effect.gen(function* () {
            const text = 'echo "after-gate $((6*7))"'
            const run = yield* kernel.invoke(terminalRun, { thread: 't1', text, open: [] })
            const before = String(
              yield* kernel.stream(terminalFollow, { name: run.name }).pipe(
                Stream.scan(
                  () => '',
                  (all, event) => all + (event._tag === 'Output' ? (event.text ?? '') : ''),
                ),
                Stream.takeUntil(all => all.includes('fake$ ')),
                Stream.runLast,
              ),
            )
            assert.include(before, 'fake$ ')
            assert.notInclude(before, 'after-gate')
            assert.notInclude(before, text)
            yield* fs.writeFileString(path.join(root, 'gate'), '')
            yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'after-gate 42')
            const after = (yield* kernel.invoke(processesLogs, { name: run.name, tail: 200 })).text
            assert.strictEqual(after.split('after-gate 42').length - 1, 1)
          }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal types the whole code once into a shell that draws its prompt twice',
    () =>
      withTerminalRun(
        root => ({
          newShellMs: 10_000,
          shell: `exec bash --noprofile --rcfile '${root}/rc' -i`,
        }),
        ({ kernel, fs, path, root }) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(path.join(root, 'rc'), `PS1='pp> '\nPROMPT_COMMAND='printf "pp> "'\n`)
            const run = yield* kernel.invoke(terminalRun, {
              thread: 't1',
              text: 'echo "twice $((6*8))"\necho "whole $((6*9))"',
              open: [],
            })
            yield* outputUntil(kernel.stream(terminalFollow, { name: run.name }), 'whole 54')
            const all = (yield* kernel.invoke(processesLogs, { name: run.name, tail: 1000 })).text
            assert.strictEqual(all.split('twice 48').length - 1, 1)
            assert.strictEqual(all.split('whole 54').length - 1, 1)
            assert.isBelow(all.indexOf('twice 48'), all.indexOf('whole 54'))
            assert.isAtLeast(all.split('pp> ').length - 1, 2)
          }),
      ),
    30_000,
  )

  it.live(
    'Run in terminal sends nothing to a full-screen program started by the start file and says so',
    () =>
      withTerminalRun(
        root => ({
          newShellMs: 600,
          shell: `exec bash --noprofile --rcfile '${root}/rc' -i`,
        }),
        fullScreenBody(({ fs, path, root, received }) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(
              path.join(root, 'screen'),
              `#!/bin/sh\nstty raw -echo\nprintf '\\033[?1049h'\nprintf 'screen-start\\n'\nexec dd of='${received}' bs=1 2>/dev/null\n`,
              { mode: 0o755 },
            )
            yield* fs.writeFileString(path.join(root, 'rc'), `exec '${root}/screen'\n`)
          }),
        ),
      ),
    30_000,
  )

  it.live(
    'Run in terminal sends nothing to a raw-mode Node program the start file runs',
    () =>
      withTerminalRun(
        root => ({
          newShellMs: 600,
          shell: `exec bash --noprofile --rcfile '${root}/rc' -i`,
        }),
        fullScreenBody(({ fs, path, root, received }) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(
              path.join(root, 'screen.mjs'),
              `const fs = process.getBuiltinModule('node:fs')
const received = process.argv[2]
process.stdin.setRawMode(true)
process.stdin.on('data', chunk => fs.appendFileSync(received, chunk))
process.stdin.resume()
process.stdout.write('\\x1b[?1049h')
process.stdout.write('screen-start\\n')
`,
            )
            yield* fs.writeFileString(path.join(root, 'rc'), `'${process.execPath}' '${root}/screen.mjs' '${received}'\n`)
          }),
        ),
      ),
    30_000,
  )
})
