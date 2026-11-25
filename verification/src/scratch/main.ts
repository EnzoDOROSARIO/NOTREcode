import { NodeRuntime, NodeServices } from '@effect/platform-node'
import { Host } from '@maocode/host'
import { Console, Effect, FileSystem, Path, Runtime, Schema, Stdio } from 'effect'
import { mao, type Recording, scrub, shoot, type ViewportName, viewports } from './drive.ts'
import { FeatureMap, FeatureMapDrift } from './feature-map.ts'
import { Scratch, ScratchFailure, type ScratchState } from './instance.ts'
import { Registry } from './registry.ts'

const usage = `node verification/src/scratch/main.ts <command> [flags]

One scripted scratch maocode instance: web + kernel on --port 0, its own MAOCODE_HOME, the scripted model (no tokens).

  smoke [--evidence <dir>]                 up → doctor → drive CLI and web → screenshots → down; the skill's own proof
  up [--evidence <dir>]                    start one; prints its --dir and URL (state in <dir>/state.json, mode 600)
  doctor --dir <dir>                       read-only health: process group, page, home, scripted model
  mao --dir <dir> -- <mao args…>           run the real CLI on the scratch home; appended to <evidence>/cli.txt
  shot --dir <dir> --name <n> [--at /path] [--expect <text>] [--phone-tap <button>]
                                           [--viewport desktop|phone|both]
                                           full-page screenshots <evidence>/<n>-<viewport>.png;
                                           --phone-tap Threads opens the phone's thread list first
  down --dir <dir> [--dry-run]             stop its process group, delete the scratch dir, prove nothing is left
  map --check [--registry <ops.json>]      fail when the feature map and the operation registry drift (every built-in on:
                                           \`mao ops --json\` + \`tools.list {scope: all}\`; --registry reads a saved listing,
                                           --registry-out saves the one it used)

--dir defaults to $MAOCODE_VERIFY_DIR. --json prints the result as JSON. Evidence defaults to verification/results/scratch/<time>/.`

class UsageError extends Schema.TaggedError<UsageError>()('UsageError', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 2
  override readonly [Runtime.errorReported] = false
}

interface Parsed {
  readonly command: string | undefined
  readonly flags: ReadonlyMap<string, string>
  readonly switches: ReadonlySet<string>
  readonly rest: ReadonlyArray<string>
}

const valued = new Set(['--dir', '--evidence', '--name', '--at', '--expect', '--phone-tap', '--viewport', '--registry', '--registry-out', '--ready-timeout-ms'])
const switched = new Set(['--json', '--dry-run', '--check', '--help'])

const parse = (args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const flags = new Map<string, string>()
    const switches = new Set<string>()
    const separator = args.indexOf('--')
    const head = separator === -1 ? args : args.slice(0, separator)
    const rest = separator === -1 ? [] : args.slice(separator + 1)
    let command: string | undefined
    for (let index = 0; index < head.length; index++) {
      const arg = head[index] ?? ''
      if (valued.has(arg)) {
        const value = head[++index]
        if (value === undefined) return yield* new UsageError({ message: `${arg} needs a value`, hint: usage })
        flags.set(arg, value)
      } else if (switched.has(arg) || arg === '-h') switches.add(arg === '-h' ? '--help' : arg)
      else if (command === undefined && !arg.startsWith('-')) command = arg
      else return yield* new UsageError({ message: `unknown argument ${arg}`, hint: usage })
    }
    return { command, flags, switches, rest } satisfies Parsed
  })

const dirOf = (parsed: Parsed) =>
  Effect.gen(function* () {
    const given = parsed.flags.get('--dir') ?? (yield* (yield* Host).env)['MAOCODE_VERIFY_DIR']
    if (given === undefined || given === '')
      return yield* new UsageError({
        message: 'which scratch instance? pass --dir',
        hint: 'Use the --dir that `up` printed, or export MAOCODE_VERIFY_DIR=<dir>.',
      })
    return given
  })

const readyTimeoutOf = (parsed: Parsed) => Number.parseInt(parsed.flags.get('--ready-timeout-ms') ?? '180000', 10)

const viewportsOf = (parsed: Parsed) =>
  Effect.gen(function* () {
    const wanted = parsed.flags.get('--viewport') ?? 'both'
    if (wanted === 'both') return ['desktop', 'phone'] satisfies ReadonlyArray<ViewportName>
    const known = Object.keys(viewports).find(name => name === wanted)
    if (known === 'desktop' || known === 'phone') return [known] satisfies ReadonlyArray<ViewportName>
    return yield* new UsageError({ message: `--viewport ${wanted} is not desktop, phone or both`, hint: usage })
  })

const checkMap = (parsed: Parsed) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const layout = yield* Scratch.layout
    const text = yield* fs
      .readFileString(layout.featureMap)
      .pipe(Effect.mapError(() => new ScratchFailure({ message: `${layout.featureMap} is missing`, hint: 'Restore the skill reference.' })))
    const parsedMap = FeatureMap.parse(text)
    const registryFile = parsed.flags.get('--registry')
    const operations = registryFile === undefined ? yield* Registry.operations() : yield* Registry.fromFile(registryFile)
    const registryOut = parsed.flags.get('--registry-out')
    if (registryOut !== undefined)
      yield* fs
        .writeFileString(registryOut, `${JSON.stringify(operations.map(id => ({ id })))}\n`)
        .pipe(Effect.mapError(error => new ScratchFailure({ message: `could not write ${registryOut}: ${error.message}`, hint: 'Check --registry-out.' })))
    const findings = [
      ...parsedMap.findings,
      ...FeatureMap.compare({ rows: parsedMap.rows, operations }),
      ...(yield* FeatureMap.evidence({ rows: parsedMap.rows, repoRoot: layout.root })),
    ]
    if (findings.length > 0)
      return yield* new FeatureMapDrift({
        message: `the feature map drifted from the operation registry (${findings.length} finding(s)):\n${FeatureMap.render(findings)}`,
        hint: `Edit ${layout.featureMap}, then re-run \`node verification/src/scratch/main.ts map --check\`.`,
      })
    yield* Console.log(`✓ feature map: ${parsedMap.rows.length} features cover all ${operations.length} registered operations; every evidence path resolves`)
  })

const printState = (state: ScratchState, json: boolean) =>
  json
    ? Console.log(JSON.stringify({ dir: state.dir, url: state.url, wsUrl: state.wsUrl, home: state.home, evidence: state.evidence, devPid: state.devPid }))
    : Console.log(
        [
          `✓ scratch instance up (scripted model, no tokens)`,
          `  web       ${state.url}`,
          `  transport ${state.wsUrl}`,
          `  home      ${state.home}`,
          `  pid       ${state.devPid} (process group)`,
          `  evidence  ${state.evidence}`,
          '',
          `export MAOCODE_VERIFY_DIR=${state.dir}`,
        ].join('\n'),
      )

const runDoctor = (dir: string, json: boolean) =>
  Effect.gen(function* () {
    const report = yield* Scratch.doctor(dir)
    if (json) yield* Console.log(JSON.stringify(report.lines))
    else for (const line of report.lines) yield* Console.log(`${line.ok ? '✓' : '✗'} ${line.what}${line.ok ? '' : `\n  → ${line.fix}`}`)
    const failed = report.lines.filter(line => !line.ok)
    if (failed.length > 0) return yield* new ScratchFailure({ message: `doctor: ${failed.length} problem(s)`, hint: failed.map(line => line.fix).join(' ') })
    return report.state
  })

/** What the smoke's finalizer reports: where the evidence went and the teardown verdict. */
interface SmokeRun {
  evidence: string | undefined
  teardown: string
}

/** The skill's own proof: one instance through its whole life, each step asserted, the transcript kept with the evidence. */
const smoke = (parsed: Parsed) => {
  const transcript: Array<string> = []
  const run: SmokeRun = { evidence: undefined, teardown: '✗ down: never reached (up failed)' }
  const step = (line: string) => Effect.sync(() => transcript.push(line)).pipe(Effect.andThen(Console.log(line)))
  const require = (condition: boolean, message: string, recording?: Recording) =>
    condition
      ? Effect.void
      : Effect.fail(new ScratchFailure({ message, hint: recording === undefined ? 'Read the transcript above.' : `Output:\n${recording.output}` }))
  const body = Effect.gen(function* () {
    const path = yield* Path.Path
    const state = yield* Effect.acquireRelease(Scratch.up({ evidence: parsed.flags.get('--evidence'), readyTimeoutMs: readyTimeoutOf(parsed) }), started =>
      Scratch.down({ dir: started.dir, dryRun: false }).pipe(
        Effect.map(report => {
          run.teardown = `✓ down: process group stopped${report.killed ? ' (SIGKILL after 15 s)' : ' on SIGTERM'}, scratch dir removed, 0 processes name it`
        }),
        Effect.catch(error => Effect.sync(() => (run.teardown = `✗ down: ${error.message}`))),
      ),
    )
    run.evidence = state.evidence
    yield* step(scrub(state, `✓ up: web ${state.url}, transport ${state.wsUrl}, home ${state.home} (scripted model)`))
    const health = yield* Scratch.doctor(state.dir)
    for (const line of health.lines) yield* step(`${line.ok ? '✓' : '✗'} doctor: ${scrub(state, line.what).replace(/group \d+/u, 'group <pid>')}`)
    yield* require(health.lines.every(line => line.ok), 'doctor found a problem')

    const title = 'verify-maocode smoke'
    const status = yield* mao({ state, args: ['status'] })
    yield* require(status.exitCode === 0 && status.output.includes(state.home), '`mao status` did not report the scratch home', status)
    yield* step('✓ cli: `mao status` reports the scratch home')
    const created = yield* mao({ state, args: ['threads', 'new', title] })
    yield* require(created.exitCode === 0 && created.output.includes(title), '`mao threads new` did not create the thread', created)
    yield* step(`✓ cli: \`mao threads new "${title}"\` created a thread`)
    const turn = yield* mao({ state, args: ['-p', 'Say hello from the scratch instance'] })
    yield* require(turn.exitCode === 0 &&
      turn.output.includes('the scripted model answered without spending a token'), '`mao -p` did not get the scripted reply', turn)
    yield* step('✓ cli: `mao -p` ran a whole agent turn on the scripted model (0 provider calls)')
    const listed = yield* mao({ state, args: ['threads', 'list'] })
    yield* require(listed.exitCode === 0 && listed.output.includes(title), '`mao threads list` does not list the new thread', listed)
    yield* step('✓ cli: `mao threads list` lists both threads')

    const files = yield* shoot({ state, name: 'threads', at: '/', expect: title, viewports: ['desktop', 'phone'], phoneTap: 'Threads' })
    yield* step(
      `✓ web: the CLI-created thread "${title}" shows in the app at 1280×800 and 390×844 (phone: Threads button) → ${files.map(file => path.basename(file)).join(', ')}`,
    )
  })
  // The transcript is written and the teardown verdict printed whether the steps passed or not.
  const report = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* Console.log(run.teardown)
    if (run.evidence === undefined) return
    yield* fs.writeFileString(path.join(run.evidence, 'smoke.txt'), `${[...transcript, run.teardown].join('\n')}\n`).pipe(Effect.ignore)
    yield* Console.log(`\nevidence: ${run.evidence} (smoke.txt, cli.txt, threads-desktop.png, threads-phone.png)`)
  })
  return body.pipe(
    Effect.scoped,
    Effect.ensuring(report),
    Effect.andThen(
      Effect.suspend(() =>
        run.teardown.startsWith('✗')
          ? Effect.fail(new ScratchFailure({ message: run.teardown, hint: 'Stop the listed PIDs, never by pattern.' }))
          : Effect.void,
      ),
    ),
  )
}

const program = Effect.gen(function* () {
  const parsed = yield* parse(yield* (yield* Stdio.Stdio).args)
  const json = parsed.switches.has('--json')
  if (parsed.switches.has('--help') || parsed.command === undefined) return yield* Console.log(usage)
  switch (parsed.command) {
    case 'smoke':
      return yield* smoke(parsed)
    case 'up':
      return yield* printState(yield* Effect.scoped(Scratch.up({ evidence: parsed.flags.get('--evidence'), readyTimeoutMs: readyTimeoutOf(parsed) })), json)
    case 'doctor':
      return yield* runDoctor(yield* dirOf(parsed), json).pipe(Effect.asVoid)
    case 'mao': {
      const state = yield* Scratch.readState(yield* dirOf(parsed))
      const recording = yield* mao({ state, args: parsed.rest })
      yield* Console.log(json ? JSON.stringify(recording) : recording.output)
      if (recording.exitCode !== 0) return yield* new ScratchFailure({ message: `mao exited ${recording.exitCode}`, hint: 'The output above names the fix.' })
      return
    }
    case 'shot': {
      const state = yield* Scratch.readState(yield* dirOf(parsed))
      const name = parsed.flags.get('--name')
      if (name === undefined) return yield* new UsageError({ message: 'shot needs --name', hint: usage })
      const files = yield* shoot({
        state,
        name,
        at: parsed.flags.get('--at') ?? '/',
        expect: parsed.flags.get('--expect'),
        viewports: yield* viewportsOf(parsed),
        phoneTap: parsed.flags.get('--phone-tap'),
      })
      return yield* Console.log(json ? JSON.stringify(files) : files.join('\n'))
    }
    case 'down': {
      const dir = yield* dirOf(parsed)
      const dryRun = parsed.switches.has('--dry-run')
      if (dryRun) {
        const state = yield* Scratch.readState(dir)
        return yield* Console.log(`would stop process group ${state.devPid} and remove ${state.dir}; evidence in ${state.evidence} is kept`)
      }
      const report = yield* Scratch.down({ dir, dryRun })
      return yield* Console.log(json ? JSON.stringify(report) : `✓ stopped and removed ${report.dir}; 0 processes name it`)
    }
    case 'map':
      if (!parsed.switches.has('--check')) return yield* new UsageError({ message: 'map needs --check', hint: usage })
      return yield* checkMap(parsed)
    default:
      return yield* new UsageError({ message: `unknown command ${parsed.command}`, hint: usage })
  }
}).pipe(Effect.tapError(error => Console.error('hint' in error ? `${error.message}\n→ ${error.hint}` : error.message)))

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
