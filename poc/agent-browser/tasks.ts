/**
 * The owner's question, measured: the engine is not the decision, the agent layer is. The same three tasks — open a
 * thread, send a message, reach Settings › Plugins and toggle one — run through four layers against the same served
 * maocode page in the same Chromium, and the run prints steps, bytes the model had to read (≈ tokens at 4 bytes each) and
 * wall-clock time per task, plus what each layer does when a ref outlives the render that issued it.
 *
 *   MAOCODE_HOME=/tmp/e-browser-home ... mao serve --port 7395
 *   taskset -c 12-15 node poc/agent-browser/tasks.ts            # all four, `E_BROWSER_ONLY=playwright` picks one
 *
 * The login link is minted fresh for each layer and is setup, not a measured step: the tasks start on the signed-in app.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Config, Console, Effect, Exit, Stream } from 'effect'
import { processTable } from './src/processes.ts'
import type { LayerServices } from './bench/layers.ts'
import { LayerFailure, makeAgentBrowserLayer, makeChromeDevtoolsLayer, makePlaywrightLayer, makePlaywrightMcpLayer, type Layer } from './bench/layers.ts'

const chrome = '/home/emi/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome'
const agentBrowser = '/home/emi/tools/agent-browser/node_modules/.bin/agent-browser'
const playwrightMcp = '/home/emi/tools/mcp/node_modules/@playwright/mcp/cli.js'
const chromeDevtoolsMcp = '/home/emi/tools/mcp/node_modules/chrome-devtools-mcp/out/Default/gen/src/bin/chrome-devtools-mcp.js'
const repositoryRoot = '/home/emi/wt/e-browser'

const threadName = /Spike thread/u
const messageText = 'Hello from the browser spike'

interface TaskResult {
  readonly task: string
  readonly success: boolean
  readonly steps: number
  readonly bytes: number
  readonly ms: number
  readonly evidence: string
}

const authenticated = (text: string) => text.includes('connected') && !text.includes('Sign in to maocode')

/** The Markdown table the README quotes: per task, then the three-task total per layer. */
const table = (rows: ReadonlyArray<{ layer: Layer; tasks: ReadonlyArray<TaskResult>; stability: string }>) => {
  const header = ['| layer | task | ok | steps | model bytes | ≈ tokens | ms | what happened |', '|---|---|---|---:|---:|---:|---:|---|']
  const body = rows.flatMap(row =>
    row.tasks.map(
      task =>
        `| ${row.layer.name} | ${task.task} | ${task.success ? 'yes' : 'no'} | ${task.steps} | ${task.bytes} | ${Math.round(task.bytes / 4)} | ${task.ms} | ${task.evidence.replace(/\|/gu, '\\|')} |`,
    ),
  )
  const totals = rows.map(row => {
    const tasks = row.tasks
    const totalBytes = tasks.reduce((sum, task) => sum + task.bytes, 0)
    return `| **${row.layer.name}** | all three | ${tasks.every(task => task.success) ? 'yes' : 'no'} | ${tasks.reduce((sum, task) => sum + task.steps, 0)} | ${totalBytes} | ${Math.round(totalBytes / 4)} | ${tasks.reduce((sum, task) => sum + task.ms, 0)} | ${row.stability.replace(/\|/gu, '\\|')} |`
  })
  return [header, ...body, '|---|---|---|---:|---:|---:|---:|---|', ...totals].join('\n')
}

/** One login link per layer: the code is single use, and a link is setup rather than a step the model paid for. */
const loginUrl = (base: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const child = yield* spawner.spawn(
      ChildProcess.make('node', ['apps/cli/src/main.ts', 'web', 'login'], {
        cwd: repositoryRoot,
        env: { MAOCODE_HOME: '/tmp/e-browser-home' },
        extendEnv: true,
        stdin: 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
      }),
    )
    const stdout = yield* Stream.mkString(Stream.decodeText(child.stdout))
    yield* child.exitCode.pipe(Effect.timeout('60 seconds'), Effect.ignore)
    const code = /#login=(\S+)/u.exec(stdout)?.[1]
    if (code === undefined) return yield* Effect.fail(new LayerFailure('`mao web login` printed no link'))
    return `${base}#login=${code}`
  })

const bytes = (steps: ReadonlyArray<{ readonly bytes: number }>) => steps.reduce((total, step) => total + step.bytes, 0)

/**
 * The inbox switch, found by its own accessible name in all three spellings: quoted on the line (agent-browser, MCP) or
 * as the child text under it (Playwright MCP's YAML when the name comes from content). Its label carries its state,
 * "Disable inbox" while the plugin is on.
 */
const inboxSwitch = (snapshot: string) => {
  const lines = snapshot.split('\n')
  const found = lines.flatMap((line, index) => {
    if (!/\bswitch\b/u.test(line)) return []
    const own = /switch\s+"([^"]*)"/u.exec(line)?.[1]
    const label =
      own !== undefined
        ? /inbox/iu.test(own)
          ? own
          : undefined
        : [lines[index + 1] ?? '', lines[index + 2] ?? ''].map(line => /"([^"]*inbox[^"]*)"/iu.exec(line)?.[1]).find(value => value !== undefined)
    return label === undefined ? [] : [{ line, label, on: /^Disable/iu.test(label) }]
  })
  return found.at(-1)
}

const timed = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = performance.now()
    const value = yield* effect
    return { value, ms: Math.round(performance.now() - started) }
  })

/**
 * The page redraws on its own after a send or a tab switch, and an agent pays for each look it takes: every snapshot in
 * this loop is a step, so a layer that needs four looks to see the change is four looks more expensive.
 */
const pollSnapshot = (layer: Layer, done: (snapshot: string) => boolean, attempts = 12) =>
  Effect.gen(function* () {
    let last = ''
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      last = yield* layer.snapshot
      if (done(last)) return last
      yield* Effect.sleep('500 millis')
    }
    return last
  })

const runTasks = (layer: Layer, base: string) =>
  Effect.gen(function* () {
    const results: Array<TaskResult> = []
    const link = yield* loginUrl(base)
    yield* layer.open(link)
    const signedIn = yield* layer.snapshot.pipe(Effect.orElseSucceed(() => ''))
    if (!authenticated(signedIn)) return yield* Effect.fail(new LayerFailure(`the layer never reached the signed-in app: ${signedIn.slice(0, 200)}`))
    yield* layer.resetSteps

    // 1. Open a thread: one snapshot to find the row, one click, one snapshot to confirm the timeline.
    const openThread = yield* timed(
      Effect.gen(function* () {
        yield* layer.snapshot
        const before = yield* pollSnapshot(layer, snapshot => /Spike thread/u.test(snapshot), 8)
        yield* layer.clickName('button', threadName)
        const after = yield* pollSnapshot(layer, snapshot => snapshot.includes('Message'), 8)
        return { before, after }
      }),
    ).pipe(Effect.exit)
    const openSteps = yield* layer.steps
    yield* layer.resetSteps
    const openOk = Exit.isSuccess(openThread) && openThread.value.value.after.includes('Message') && openThread.value.value.after.includes('Spike thread')
    results.push({
      task: 'open a thread',
      success: openOk,
      steps: openSteps.length,
      bytes: bytes(openSteps),
      ms: openThread._tag === 'Success' ? openThread.value.ms : 0,
      evidence: openOk
        ? 'timeline and composer drawn'
        : `failed: ${openThread._tag === 'Failure' ? String(openThread.cause).slice(0, 160) : 'the thread view did not draw'}`,
    })

    // 2. Send a message: fill the composer, press Send, wait for the conversation to grow.
    const send = yield* timed(
      Effect.gen(function* () {
        yield* layer.fillName('textbox', /^Message$/u, messageText)
        yield* layer.clickName('button', /^Send$/u)
        return yield* pollSnapshot(layer, snapshot => snapshot.includes(messageText) || snapshot.includes('Scratch reply'))
      }),
    ).pipe(Effect.exit)
    const sendSteps = yield* layer.steps
    yield* layer.resetSteps
    const sendOk = Exit.isSuccess(send) && (send.value.value.includes(messageText) || send.value.value.includes('Scratch reply'))
    results.push({
      task: 'send a message',
      success: sendOk,
      steps: sendSteps.length,
      bytes: bytes(sendSteps),
      ms: send._tag === 'Success' ? send.value.ms : 0,
      evidence: sendOk
        ? 'the message reached the conversation'
        : `failed: ${send._tag === 'Failure' ? String(send.cause).slice(0, 160) : 'no message in the conversation'}`,
    })

    // 3. Ref stability: a handle taken on the thread view, used after a re-render. Only a layer that issues refs answers.
    const before = yield* layer.snapshot.pipe(Effect.orElseSucceed(() => ''))
    const ref = yield* layer.refFor(/New thread/u).pipe(Effect.exit)
    yield* layer.clickName('button', threadName).pipe(Effect.ignore)
    const stale = yield* Exit.isSuccess(ref) ? layer.clickRef(ref.value).pipe(Effect.exit) : Effect.succeed(Exit.fail(new LayerFailure('no ref issued')))
    const stability = Exit.isSuccess(ref)
      ? Exit.isSuccess(stale)
        ? `ref ${ref.value} survived a re-render`
        : `ref ${ref.value} refused after a re-render: ${String(stale.cause).slice(0, 160)}`
      : 'no refs issued (role + name only)'
    yield* layer.resetSteps

    // 4. Settings › Plugins: toggle the inbox switch, then read the switch's own label back.
    const settings = yield* timed(
      Effect.gen(function* () {
        yield* layer.clickName('button', /^Settings$/u)
        yield* layer.snapshot
        yield* layer.clickName('tab', /^Plugins$/u)
        const panel = yield* pollSnapshot(layer, snapshot => inboxSwitch(snapshot) !== undefined)
        const before = inboxSwitch(panel)
        if (before === undefined) throw new LayerFailure(`the Plugins tab renders no inbox switch (panel ${panel.length} chars)`)
        yield* layer.clickName('switch', new RegExp(before.label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'))
        const after = yield* pollSnapshot(layer, snapshot => {
          const current = inboxSwitch(snapshot)
          return current !== undefined && current.label !== before.label
        })
        const settled = inboxSwitch(after)
        return { before, settled }
      }),
    ).pipe(Effect.exit)
    const settingsSteps = yield* layer.steps
    yield* layer.resetSteps
    const toggled =
      Exit.isSuccess(settings) && settings.value.value.settled !== undefined && settings.value.value.settled?.label !== settings.value.value.before.label
    results.push({
      task: 'settings › plugins, toggle one',
      success: toggled,
      steps: settingsSteps.length,
      bytes: bytes(settingsSteps),
      ms: settings._tag === 'Success' ? settings.value.ms : 0,
      evidence: toggled
        ? `inbox ${settings.value.value.before.on ? 'On' : 'Off'} → ${settings.value.value.settled?.on ? 'On' : 'Off'} ("${settings.value.value.before.label}" → "${settings.value.value.settled?.label}")`
        : `failed: ${settings._tag === 'Failure' ? String(settings.cause).slice(0, 120) : 'the switch did not change'}`,
    })

    return { results, stability, snapshotBytes: new TextEncoder().encode(before).byteLength }
  })

const makeLayers = Effect.gen(function* () {
  const playwright = yield* makePlaywrightLayer({})
  const agentBrowserLayer = yield* makeAgentBrowserLayer({ binary: agentBrowser })
  const playwrightMcpLayer = yield* makePlaywrightMcpLayer({ cli: playwrightMcp, chrome })
  const devtools = yield* makeChromeDevtoolsLayer({ cli: chromeDevtoolsMcp, chrome })
  const entries: ReadonlyArray<{
    readonly layer: Layer
    readonly close: Effect.Effect<void, never, LayerServices>
    readonly processes: ReadonlyArray<string>
  }> = [
    { layer: playwright.layer, close: playwright.close.pipe(Effect.ignore), processes: ['chrome-linux64/chrome'] },
    { layer: agentBrowserLayer.layer, close: agentBrowserLayer.close.pipe(Effect.ignore), processes: ['agent-browser'] },
    { layer: playwrightMcpLayer.layer, close: playwrightMcpLayer.close.pipe(Effect.ignore), processes: ['@playwright/mcp'] },
    { layer: devtools.layer, close: devtools.close.pipe(Effect.ignore), processes: ['chrome-devtools-mcp'] },
  ]
  return entries
})

const program = Effect.gen(function* () {
  const base = yield* Config.String('E_BROWSER_URL').pipe(Config.withDefault('http://127.0.0.1:7395/'))
  const only = yield* Config.String('E_BROWSER_ONLY').pipe(Config.withDefault(''))
  const entries = yield* makeLayers
  const selected = only.length === 0 ? entries : entries.filter(entry => only.split(',').includes(entry.layer.name))
  const rows: Array<{ layer: Layer; tasks: ReadonlyArray<TaskResult>; stability: string }> = []
  for (const entry of selected) {
    yield* Console.log(`# ${entry.layer.name}: ${entry.layer.model} · acts by ${entry.layer.actionModel}`)
    const baseline = new Set((yield* processTable).map(sample => sample.pid))
    const measured = yield* runTasks(entry.layer, base).pipe(
      Effect.map(result => ({ _tag: 'Success' as const, ...result })),
      Effect.catch(error => Effect.succeed({ _tag: 'Failure' as const, layer: entry.layer, reason: String(error).slice(0, 300) })),
    )
    yield* entry.close.pipe(Effect.ignore)
    if (measured._tag === 'Failure') {
      yield* Console.error(`${entry.layer.name} failed: ${measured.reason}`)
      continue
    }
    const left = yield* Effect.gen(function* () {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const table = yield* processTable
        const left = table.filter(sample => !baseline.has(sample.pid) && entry.processes.some(marker => sample.command.includes(marker)))
        if (left.length === 0 || attempt === 9) return left.length
        yield* Effect.sleep('500 millis')
      }
      return 0
    })
    rows.push({ layer: entry.layer, tasks: measured.results, stability: `${measured.stability}; ${left} processes left` })
    yield* Console.log(JSON.stringify({ layer: entry.layer.name, tasks: measured.results, stability: measured.stability, leftover: left }))
    yield* Effect.sleep('1 second')
  }
  yield* Console.log(table(rows))
})

Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeServices.layer), Effect.timeout('20 minutes'))).catch(error => {
  console.error('TASKS FAILED', (error instanceof Error ? error.stack : String(error))?.slice(0, 3000))
  process.exit(1)
})
