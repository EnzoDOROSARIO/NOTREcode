// Measures warm and cold start of every packaging variant with hyperfine; run bench/build.ts first.
// Usage: node bench/run.ts [runs]
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Schema } from 'effect'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const runs = Number(process.argv[2] ?? 30)
const work = mkdtempSync(join(tmpdir(), 'mao-bench-'))
const home = join(work, 'home')
const fresh = join(work, 'fresh')
const tsCompileCache = join(work, 'ts-compile-cache')
const bundleCompileCache = join(root, 'dist/.compile-cache')
mkdirSync(home)

interface Variant {
  readonly name: string
  /** Shell command; `{artifact}` is the artifact path, replaced by a fresh copy (new inode) in `install` mode. */
  readonly command: string
  readonly artifact?: string
  readonly env?: Readonly<Record<string, string>>
  readonly compileCache?: string
  /** Probes isolate one startup phase and take no CLI arguments. */
  readonly probe?: boolean
}

const variants: ReadonlyArray<Variant> = [
  { name: 'probe: empty .ts file (node floor)', command: 'node bench/probes/floor.ts', probe: true },
  { name: "probe: import 'effect/Effect'", command: 'node bench/probes/import-effect-module.ts', probe: true },
  { name: "probe: import 'effect' (barrel)", command: 'node bench/probes/import-effect.ts', probe: true },
  { name: "probe: import '@maocode/kernel'", command: 'node bench/probes/import-kernel.ts', probe: true },
  { name: 'probe: import + build kernel with threads plugin', command: 'node bench/probes/boot-kernel.ts', probe: true },
  { name: 'node src/cli.ts (type stripping)', command: 'node src/cli.ts' },
  { name: 'node src/cli.ts + NODE_COMPILE_CACHE', command: 'node src/cli.ts', env: { NODE_COMPILE_CACHE: tsCompileCache }, compileCache: tsCompileCache },
  { name: 'node dist/mao.mjs (rolldown, minified)', command: 'node {artifact}', artifact: 'dist/mao.mjs' },
  { name: 'node dist/mao-cached.mjs (bundle + enableCompileCache)', command: 'node dist/mao-cached.mjs', compileCache: bundleCompileCache },
  { name: 'bun dist/mao-bun.mjs (bun runtime)', command: 'bun {artifact}', artifact: 'dist/mao-bun.mjs' },
  { name: 'bun build --compile', command: '{artifact}', artifact: 'dist/mao-bun' },
  { name: 'bun build --compile --bytecode', command: '{artifact}', artifact: 'dist/mao-bun-bytecode' },
]

const commands: ReadonlyArray<string> = ['ops', 'threads list']

/** warm: caches filled. cold: V8 compile cache and SQLite db removed before each run. install: cold plus a fresh copy of the artifact. */
type Mode = 'warm' | 'cold' | 'install'

const percentile = (sorted: ReadonlyArray<number>, fraction: number): number =>
  sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN

const Quantity = Schema.Struct({ value: Schema.Number })
const HyperfineExport = Schema.fromJsonString(
  Schema.Struct({
    results: Schema.Tuple([Schema.Struct({ measurements: Schema.Array(Schema.Struct({ time_wall_clock: Quantity, memory_peak_resident: Quantity })) })]),
  }),
)
const parseHyperfine = (json: string) => {
  const [result] = Schema.decodeUnknownSync(HyperfineExport)(json).results
  return {
    times: result.measurements.map(measurement => measurement.time_wall_clock.value),
    memory: result.measurements.map(measurement => measurement.memory_peak_resident.value),
  }
}

const measure = (variant: Variant, command: string, mode: Mode) => {
  const artifactName = variant.artifact?.split('/').at(-1) ?? ''
  const artifactPath = mode === 'install' ? join(fresh, artifactName) : join(root, variant.artifact ?? '')
  const copyArtifact = variant.artifact ? `rm -rf ${fresh} && mkdir -p ${fresh} && cp ${join(root, variant.artifact)} ${artifactPath}` : 'true'
  const coldReset = [
    `rm -rf ${home}/threads.db`,
    variant.compileCache ? `rm -rf ${variant.compileCache}` : 'true',
    mode === 'install' ? copyArtifact : 'true',
  ].join(' && ')
  const full = `${variant.command.replaceAll('{artifact}', artifactPath)}${variant.probe ? '' : ` ${command}`}`
  const exportPath = join(work, 'result.json')
  const args = ['--style', 'none', '--runs', String(runs), '--export-json', exportPath]
  const prepared = mode === 'warm' ? [...args, '--warmup', '3'] : [...args, '--prepare', coldReset]
  const env: Record<string, string> = { ...process.env, ...variant.env, MAO_HOME: home }
  if (variant.env?.['NODE_COMPILE_CACHE'] === undefined) delete env['NODE_COMPILE_CACHE']
  execFileSync('hyperfine', [...prepared, full], { cwd: root, env, stdio: ['ignore', 'ignore', 'inherit'] })
  const result = parseHyperfine(readFileSync(exportPath, 'utf8'))
  const times = result.times.map(seconds => seconds * 1000).toSorted((left, right) => left - right)
  const memory = result.memory.toSorted((left, right) => left - right)
  return {
    variant: variant.name,
    command,
    mode,
    runs: times.length,
    minMs: times[0] ?? Number.NaN,
    medianMs: percentile(times, 0.5),
    p95Ms: percentile(times, 0.95),
    peakRssMb: percentile(memory, 0.5) / 1024 / 1024,
  }
}

const modesFor = (variant: Variant): ReadonlyArray<Mode> => {
  if (variant.probe) return ['warm']
  return variant.artifact ? ['install', 'cold', 'warm'] : ['cold', 'warm']
}

const rows = variants.flatMap(variant => (variant.probe ? ['-'] : commands).flatMap(command => modesFor(variant).map(mode => measure(variant, command, mode))))

const format = (value: number) => value.toFixed(1)
const table = [
  '| Variant | Command | Mode | Runs | Min ms | Median ms | p95 ms | Peak RSS MB (median) |',
  '| --- | --- | --- | --: | --: | --: | --: | --: |',
  ...rows.map(
    row =>
      `| ${row.variant} | ${row.command} | ${row.mode} | ${row.runs} | ${format(row.minMs)} | ${format(row.medianMs)} | ${format(row.p95Ms)} | ${format(row.peakRssMb)} |`,
  ),
].join('\n')

writeFileSync(join(root, 'bench/results.md'), `${table}\n`)
process.stdout.write(`${table}\n`)
rmSync(work, { recursive: true, force: true })
