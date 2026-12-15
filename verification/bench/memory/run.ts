/**
 * The memory bench over the built CLI: one ledger entry per scenario and runtime variant, appended as JSON lines.
 *
 *   node verification/bench/memory/run.ts [--dist <dir>] [--runs 5] [--only <prefix>] [--harnesses] [--out <file>] [--record]
 *
 * `--dist` is the build to measure (default `/tmp/notre-memory/dist`; missing `notre.mjs` fails with the build command).
 * `--runs` is how many times each scenario runs; a scenario's entry keeps the median/min/max of every sample of every run.
 * `--only` matches a scenario name prefix; `--harnesses` adds pi, Codex, Claude Code, opencode and DSH, each skipped when
 * its binary is missing. `--out` writes the entries as JSONL; `--record` appends them to the committed
 * `verification/bench/memory/results/ledger.jsonl`, the file `compare.ts` and the periodic `memory/ledger` check read.
 *
 * Nothing leaves the machine: every harness is pointed at a local mock LLM streaming for 30 s, so no token is spent.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Option, Path, Schema, Stdio } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { machineKey, MemoryEntry } from '../../../verification/src/memory/ledger.ts'
import { Host } from '../../../packages/host/src/index.ts'
import { startMockLlm } from './mock-llm.ts'
import { Samples, type TreeSample } from './sample.ts'
import { type Scenario, type ScenarioContext, Scenarios } from './scenarios.ts'

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const has = (args: ReadonlyArray<string>, name: string) => args.includes(name)

const tool = (command: string, toolArgs: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* spawner.string(ChildProcess.make(command, toolArgs)).pipe(Effect.orElseSucceed(() => ''))
  })

const timeoutPerScenario = '10 minutes'

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const host = yield* Host
  const args = yield* (yield* Stdio.Stdio).args
  const dist = path.resolve(flag(args, '--dist') ?? '/tmp/notre-memory/dist')
  const runs = Number(flag(args, '--runs') ?? '5')
  const only = flag(args, '--only')
  const out = flag(args, '--out')
  const record = has(args, '--record')
  const withHarnesses = has(args, '--harnesses')
  const repoRoot = path.resolve(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))), '..', '..', '..')
  const ledger = path.join(repoRoot, 'verification', 'bench', 'memory', 'results', 'ledger.jsonl')
  const work = '/tmp/notre-memory/work'
  yield* fs.makeDirectory(path.join(work, 'project'), { recursive: true })

  // The visible build identity: a non-empty `@` is a working copy whose files the bundle was built from, so it says so.
  const commitOf = (revision: string) => tool('jj', ['log', '-r', revision, '--no-graph', '-T', 'commit_id.short(12)']).pipe(Effect.map(text => text.trim()))
  const top = yield* commitOf('@')
  const empty = (yield* tool('jj', ['log', '-r', '@', '--no-graph', '-T', 'empty'])).trim() === 'true'
  const commit = empty ? yield* commitOf('@-') : top
  const sysctl = (name: string) => tool('sysctl', ['-n', name]).pipe(Effect.map(text => text.trim()))
  const machine = machineKey({
    model: yield* sysctl('hw.model'),
    memBytes: Number(yield* sysctl('hw.memsize')),
    platform: host.platform,
    arch: host.arch,
  })
  const cpu = yield* sysctl('machdep.cpu.brand_string')
  const bun = (yield* tool('bun', ['--version'])).trim()
  const load1 = Number(/([\d.]+)/u.exec(yield* sysctl('vm.loadavg'))?.[1] ?? Number.NaN)
  const at = new Date(yield* Clock.currentTimeMillis).toISOString()
  yield* Console.log(
    `memory bench · ${commit}${empty ? '' : ' (working copy)'} · ${machine} · ${cpu} · Node ${host.nodeVersion ?? ''}${bun === '' ? '' : ` · Bun ${bun}`} · load1 ${load1}`,
  )

  const variants = yield* Scenarios.runtimeVariants(dist)
  const versions = new Map<string, string>()
  for (const variant of variants) {
    const text = yield* tool(variant.command[0] ?? 'node', [...variant.command.slice(1), '--version'])
    versions.set(variant.name, /notre (\S+)/u.exec(text)?.[1] ?? text.trim())
  }

  const installed = withHarnesses ? yield* Scenarios.installedHarnesses() : new Map<string, string>()
  const harnessPrefixes = [...installed.keys()].map(name => `${name}.`)
  const allScenarios: ReadonlyArray<Scenario> = [...Scenarios.notrecode, ...(withHarnesses ? Scenarios.harnesses(new Set(installed.keys())) : [])]
  // `--only` takes prefixes, comma-separated so the periodic check can re-measure just the scenarios that regressed.
  const prefixes =
    only === undefined
      ? undefined
      : only
          .split(',')
          .map(prefix => prefix.trim())
          .filter(prefix => prefix !== '')
  const selected = allScenarios.filter(scenario => prefixes === undefined || prefixes.some(prefix => scenario.name.startsWith(prefix)))
  if (selected.length === 0)
    return yield* Effect.die(new Error(`--only ${only ?? ''} matches no scenario; known: ${allScenarios.map(scenario => scenario.name).join(', ')}`))

  const mock = yield* startMockLlm({ turnMs: 30_000, chunks: 60 })
  const token = globalThis.crypto.randomUUID()
  const entries: Array<typeof MemoryEntry.Type> = []

  const measure = (scenario: Scenario, context: ScenarioContext) =>
    Effect.gen(function* () {
      const samples: Array<TreeSample> = []
      for (let run = 1; run <= runs; run++) {
        const started = yield* Clock.currentTimeMillis
        const taken = yield* scenario.measure(context).pipe(Effect.timeoutOption(timeoutPerScenario))
        if (Option.isNone(taken)) return yield* Effect.die(new Error(`${scenario.name} did not finish in ${timeoutPerScenario}`))
        // A harness that exited before its turn (an onboarding dialog, a missing binary) leaves nothing to sample: the
        // scenario is reported as skipped by absence rather than recorded as a 0 MB entry.
        if (taken.value.length === 0) {
          yield* Console.log(`  ${scenario.name} · ${context.runtime.name} · run ${run}/${runs}: no process left to sample, skipped`)
          return
        }
        samples.push(...taken.value)
        yield* Console.log(
          `  ${scenario.name} · ${context.runtime.name} · run ${run}/${runs}: ${taken.value.length} sample(s) in ${Math.round((yield* Clock.currentTimeMillis) - started)} ms`,
        )
      }
      const measured: typeof MemoryEntry.Type = {
        schema: 1,
        at,
        commit,
        dirty: !empty,
        version: versions.get(context.runtime.name) ?? context.runtime.name,
        machine,
        cpu,
        node: host.nodeVersion ?? 'unknown',
        load1,
        scenario: scenario.name,
        variant: context.runtime.name,
        runs,
        footprintMb: Samples.stats(samples.map(sample => sample.footprintMb)),
        rssMb: Samples.stats(samples.map(sample => sample.rssMb)),
      }
      const entry: typeof MemoryEntry.Type = bun === '' ? measured : { ...measured, bun }
      entries.push(entry)
      yield* Console.log(
        `  → ${entry.scenario} · ${entry.variant}: footprint ${entry.footprintMb.median} MB (${entry.footprintMb.min}–${entry.footprintMb.max}) · rss ${entry.rssMb.median} MB`,
      )
    })

  for (const scenario of selected) {
    const prefix = harnessPrefixes.find(candidate => scenario.name.startsWith(candidate))
    if (prefix !== undefined) {
      const name = prefix.slice(0, -1)
      yield* measure(scenario, { runtime: { name: `${name}@${installed.get(name) ?? 'unknown'}`, command: [] }, mock, work, token })
      continue
    }
    for (const variant of variants) yield* measure(scenario, { runtime: variant, mock, work, token })
  }

  // Decode before writing: a field the schema does not have (or a missing one) fails here, not in the periodic check.
  yield* Effect.forEach(entries, entry => Schema.decodeUnknownEffect(MemoryEntry)(entry), { discard: true })
  const lines = entries.map(entry => `${JSON.stringify(entry)}\n`).join('')
  if (out !== undefined) {
    yield* fs.writeFileString(out, lines)
    yield* Console.log(`entries: ${out}`)
  }
  if (record) {
    yield* fs.makeDirectory(path.dirname(ledger), { recursive: true })
    yield* fs.writeFileString(ledger, lines, { flag: 'a' })
    yield* Console.log(`recorded ${entries.length} entry(ies) in ${ledger}`)
  }
}).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer), Effect.provide(NodeServices.layer))

await Effect.runPromise(program)
