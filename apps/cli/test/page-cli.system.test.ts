import * as NodeServices from '@effect/platform-node/NodeServices'
import { chromium } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { recordOutput } from './harness.ts'

/**
 * `mao page` against the real app: the dev server on an ephemeral port, Chromium with native WebMCP attached over the
 * Chrome DevTools protocol, then the CLI lists the tools and calls `page.state` and a layout action. The page is the
 * same one a person has open; the CLI never touches CSS selectors. `--launch` starts its own Chromium once.
 */

const Ready = Schema.fromJsonString(Schema.Struct({ url: Schema.String, wsUrl: Schema.String, home: Schema.String }))
const Devtools = /DevTools listening on (ws:\/\/\S+)/u

const repository = Effect.map(Path.Path, path => path.resolve(import.meta.dirname, '..', '..', '..'))

/** A child's whole stdout and stderr and its exit code, read concurrently so neither pipe stalls the process. */
const run = (options: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
}) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(options.command, options.args, { cwd: options.cwd, env: options.env, extendEnv: true, killSignal: 'SIGKILL' }),
    )
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
      { concurrency: 'unbounded' },
    )
    return { stdout, stderr, exitCode, success: exitCode === 0, output: `${stdout}${stderr}` }
  })

const startDev = (options: { readonly cwd: string; readonly node: string; readonly home: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(options.node, ['apps/web/src/dev.ts', '--port', '0', '--server-port', '0', '--home', options.home], {
        cwd: options.cwd,
        env: { MAOCODE_OPEN: '0' },
        extendEnv: true,
        killSignal: 'SIGKILL',
      }),
    )
    const line = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter(candidate => candidate.startsWith('READY ')),
      Stream.runHead,
      Effect.timeout('60 seconds'),
      Effect.catchTag('TimeoutError', () => Effect.die(new Error('the dev server printed no READY line in 60 s'))),
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`the dev server exited (${yield* child.exitCode}) before READY`))
    return yield* Schema.decodeUnknownEffect(Ready)(line.value.slice('READY '.length))
  })

/** A Chromium of this repository's Playwright, with native WebMCP and DevTools on, opened at `url`. */
const startChrome = (options: { readonly url: string; readonly profile: string }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make(
        chromium.executablePath(),
        [
          '--headless=new',
          '--remote-debugging-port=0',
          `--user-data-dir=${options.profile}`,
          '--enable-blink-features=WebMCP',
          '--no-first-run',
          '--no-default-browser-check',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          options.url,
        ],
        { killSignal: 'SIGKILL' },
      ),
    )
    const line = yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.filter(candidate => Devtools.test(candidate)),
      Stream.runHead,
      Effect.timeout('30 seconds'),
      Effect.catchTag('TimeoutError', () => Effect.die(new Error('Chromium printed no DevTools line in 30 s'))),
    )
    if (Option.isNone(line)) return yield* Effect.die(new Error(`Chromium exited (${yield* child.exitCode}) before its DevTools line`))
    const webSocketDebuggerUrl = Devtools.exec(line.value)?.[1] ?? ''
    const url = new URL(webSocketDebuggerUrl)
    return { endpoint: `${url.protocol === 'wss:' ? 'https' : 'http'}://${url.host}`, webSocketDebuggerUrl }
  })

describe('mao page', () => {
  it.layer(NodeServices.layer, { excludeTestServices: true })(it => {
    it.effect(
      'lists the tools an open page registered, calls page.state and a layout action, and launches its own browser with --launch',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const root = yield* repository
          const node = globalThis.process.execPath
          const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-page-' })
          yield* fs.makeDirectory(`${scratch}/dev-home`, { recursive: true })
          yield* fs.makeDirectory(`${scratch}/cli-home`, { recursive: true })
          yield* fs.makeDirectory(`${scratch}/project`, { recursive: true })
          yield* fs.makeDirectory(`${scratch}/profile`, { recursive: true })

          const dev = yield* startDev({ cwd: root, node, home: `${scratch}/dev-home` })
          const chrome = yield* startChrome({ url: dev.url, profile: `${scratch}/profile` })
          const mao = (args: ReadonlyArray<string>) =>
            run({
              command: node,
              args: ['apps/cli/src/main.ts', ...args],
              cwd: root,
              env: { MAOCODE_HOME: `${scratch}/cli-home`, MAOCODE_PROJECT: `${scratch}/project`, MAOCODE_OPEN: '0' },
            })
          const transcript: Array<string> = []
          const called = (args: ReadonlyArray<string>, result: { readonly output: string }) =>
            transcript.push(`$ mao ${args.join(' ')}\n${result.output.trimEnd()}`)
          const ok = (args: ReadonlyArray<string>) =>
            Effect.gen(function* () {
              const result = yield* mao(args)
              called(args, result)
              assert.isTrue(result.success, `${args.join(' ')} failed:\n${result.output}`)
              return result
            })

          const listed = yield* ok(['page', 'tools', '--devtools', chrome.endpoint])
          for (const tool of ['page.state', 'page.layout.open', 'page.layout.command', 'page.palette.open'])
            assert.include(listed.stdout, tool, `the open page registered ${tool}`)
          assert.include(listed.stdout, 'threads.create', 'the dev app exposes its operations to the page as tools too')

          // The human form of `page call` is the page's own answer text: the state as the app shows it.
          const State = Schema.fromJsonString(
            Schema.Struct({
              connection: Schema.String,
              layout: Schema.Struct({ groups: Schema.Array(Schema.Struct({ panels: Schema.Array(Schema.Struct({ kind: Schema.String })) })) }),
            }),
          )

          const state = yield* ok(['page', 'call', 'page.state', '--devtools', chrome.endpoint])
          assert.strictEqual(Schema.decodeUnknownSync(State)(state.stdout).connection, 'connected', 'page.state is the real app state')

          const opened = yield* ok(['page', 'call', 'page.layout.open', '--input', '{"kind":"settings"}', '--devtools', chrome.endpoint])
          assert.include(
            Schema.decodeUnknownSync(State)(opened.stdout).layout.groups.flatMap(group => group.panels.map(panel => panel.kind)),
            'settings',
            'the layout action answered the state with the new panel, from the real shell update',
          )

          // An exposed operation, called through the page's own connection (not the CLI's runtime): the page executes it,
          // so its participant, exposure and guards apply exactly as for a click, with a `webmcp:` correlation id.
          const created = yield* ok(['page', 'call', 'threads.create', '--input', '{"title":"from mao page"}', '--devtools', chrome.endpoint])
          const thread = Schema.decodeUnknownSync(
            Schema.fromJsonString(Schema.Struct({ id: Schema.String, title: Schema.String, createdAt: Schema.Number, updatedAt: Schema.Number })),
          )(created.stdout)
          assert.strictEqual(thread.title, 'from mao page', 'an exposed operation ran in the page, through the CLI')

          const refused = yield* mao(['page', 'call', 'page.layout.reset', '--devtools', chrome.endpoint])
          called(['page', 'call', 'page.layout.reset', '--devtools', chrome.endpoint], refused)
          assert.isFalse(refused.success, 'a destructive page action without confirm is refused')
          assert.include(refused.output, 'confirm', 'the refusal says what the action needs')

          // `--launch` starts its own Chromium (Playwright's) with WebMCP on: no DevTools endpoint of ours is involved.
          // Asserted, not recorded: it lists the same tools at the same URL, in a browser the CLI opened itself.
          const launched = yield* mao(['page', 'tools', '--launch', dev.url, '--json'])
          assert.isTrue(launched.success, launched.output)
          const launchEndpoint = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ devtools: Schema.String })))(launched.stdout).devtools
          assert.match(launchEndpoint, /^http:\/\/127\.0\.0\.1:\d+$/u, 'the launched browser is a real DevTools endpoint')
          assert.include(launched.stdout, 'page.state', '--launch lists the tools of the page it opened')
          const live = yield* mao(['page', 'call', 'page.state', '--launch', dev.url])
          assert.isTrue(live.success, live.output)
          assert.strictEqual(Schema.decodeUnknownSync(State)(live.stdout).connection, 'connected', 'a browser --launch opened is connected too')

          yield* recordOutput({
            name: 'page-cli',
            command: 'mao page … against the dev app (Chromium, --remote-debugging-port)',
            text: transcript.join('\n\n'),
            replace: [
              [dev.url, 'http://127.0.0.1:<dev-port>'],
              [chrome.endpoint, 'http://127.0.0.1:<devtools-port>'],
              [scratch, '<scratch>'],
              [root, '<repo>'],
              [thread.id, '<thread>'],
              [String(thread.createdAt), '<time>'],
              [String(thread.updatedAt), '<time>'],
            ],
          })
        }),
      // One dev server (~3 s), one Chromium, six one-shot `mao` boots (~1.4 s each) and `--launch`'s own Chromium: the
      // 2 s default is for in-process tests; this one starts real processes and a browser on a loaded machine.
      180_000,
    )
  })
})
