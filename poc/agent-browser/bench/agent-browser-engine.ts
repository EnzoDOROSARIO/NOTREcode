import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Option, Stream } from 'effect'
import { processTable, rssOfCommandsMatching } from '../src/processes.ts'
import { optional, round, type EngineResult } from './result.ts'
import type { EngineInput } from './playwright-engine.ts'

const settle = Effect.sleep('1500 millis')

/** agent-browser's own chrome, and the daemon that drives it: the two command-line markers its footprint adds up to. */
const markers = ['agent-browser-linux-x64', 'chrome-linux64/chrome']

const runCli = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make('/home/emi/tools/agent-browser/node_modules/.bin/agent-browser', [...args], {
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        forceKillAfter: '5 seconds',
      }),
    )
    const [stdout, stderr] = yield* Effect.all([Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr))], {
      concurrency: 'unbounded',
    })
    yield* child.exitCode.pipe(Effect.timeout('60 seconds'), Effect.ignore)
    return { stdout, stderr }
  })

const lines = (text: string) => text.split('\n').filter(line => line.trim().length > 0)

/**
 * The vercel-labs CLI, driven the way an agent drives it: one process per command, against the daemon and Chromium it
 * starts behind them. Its `snapshot` prints the accessibility tree with refs, which is the same shape the prototype
 * produces from Playwright's ariaSnapshot.
 */
export const measureAgentBrowser = (input: EngineInput) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const unsupported: Array<string> = []
    yield* runCli(['close', '--all'])
    yield* runCli(['state', 'clear']).pipe(Effect.ignore)
    const started = performance.now()
    yield* runCli(['open', 'about:blank'])
    const launchMs = round(performance.now() - started)
    yield* settle
    const idle = rssOfCommandsMatching(yield* processTable, markers)
    yield* runCli(['open', input.loginUrl])
    yield* runCli(['wait', '--text', 'connected'])
    yield* runCli(['open', input.url])
    yield* settle
    const page = rssOfCommandsMatching(yield* processTable, markers)
    const snapshot = yield* optional(unsupported, 'snapshot', runCli(['snapshot']))
    const snapshotText = Option.isSome(snapshot) ? snapshot.value.stdout : ''
    const screenshotPath = '/tmp/e-browser-bench-agent-browser.png'
    const screenshot = yield* optional(unsupported, 'screenshot', runCli(['screenshot', screenshotPath]))
    const console = yield* optional(unsupported, 'console', runCli(['console']))
    const network = yield* optional(unsupported, 'network', runCli(['network', 'requests']))
    const dom = yield* optional(unsupported, 'dom', runCli(['get', 'html', 'body']))
    const clickRef = /\[ref=(e\d+)\]/u.exec(snapshotText)
    const clickedAt = performance.now()
    if (clickRef !== null) yield* optional(unsupported, 'act', runCli(['click', clickRef[1] ?? '']))
    const actMs = clickRef === null ? null : Math.round(performance.now() - clickedAt)
    const external = yield* Effect.exit(runCli(['open', 'https://example.com/']))
    const allowed = yield* Effect.exit(runCli(['open', input.url]))
    const screenshotBytes = Option.isSome(screenshot)
      ? yield* fs.stat(screenshotPath).pipe(
          Effect.map(info => Number(info.size)),
          Effect.orElseSucceed(() => 0),
        )
      : null
    yield* runCli(['close', '--all'])
    yield* settle
    const after = rssOfCommandsMatching(yield* processTable, markers)
    return {
      engine: 'agent-browser',
      version: 'agent-browser 0.45.0 (vercel-labs, Apache-2.0)',
      binaryBytes: 8_000_000,
      launchMs,
      idleRssMb: idle.rssMb,
      pageRssMb: page.rssMb,
      domBytes: Option.isSome(dom) ? new TextEncoder().encode(dom.value.stdout).byteLength : null,
      ariaBytes: snapshotText.length === 0 ? null : new TextEncoder().encode(snapshotText).byteLength,
      ariaNodes: snapshotText.length === 0 ? null : lines(snapshotText).filter(line => line.trimStart().startsWith('- ')).length,
      consoleEntries: Option.isSome(console) ? lines(console.value.stdout).length : null,
      networkRequests: Option.isSome(network) ? lines(network.value.stdout).length : null,
      screenshotBytes,
      actMs,
      actTarget: clickRef === null ? null : `ref ${clickRef[1]}`,
      blockedExternal: !(external._tag === 'Success' && external.value.stdout.toLowerCase().includes('example.com')),
      allowedDevServer: allowed._tag === 'Success',
      guard: 'none by default: the CLI opens any origin; a policy would have to wrap it',
      leftoverPids: after.processes,
      unsupported,
      note: `one daemon serves every session (cookies and pages included) unless each session gets its own profile; ${idle.processes} processes idle, ${page.processes} with the page open`,
    } satisfies EngineResult
  }).pipe(Effect.timeout('5 minutes'))
