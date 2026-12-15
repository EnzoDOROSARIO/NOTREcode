/**
 * Compares a fresh run against the committed ledger:
 *
 *   node verification/bench/memory/compare.ts [--ledger <file>] [--candidate <entries.jsonl>] [--pct 10] [--min-mb 5]
 *
 * The ledger defaults to `verification/bench/memory/results/ledger.jsonl`; the candidate comes from `run.ts --out`. One row per
 * `machine|scenario|variant`, against the newest ledger entry for that key whose commit differs. Exit 1 when any row
 * regressed, so the periodic `memory/ledger` check can run it as-is.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { Host } from '../../../packages/host/src/index.ts'
import { compareLedger, MemoryEntry } from '../../../verification/src/memory/ledger.ts'

const flag = (args: ReadonlyArray<string>, name: string) => {
  const index = args.indexOf(name)
  return index === -1 ? undefined : args[index + 1]
}
const has = (args: ReadonlyArray<string>, name: string) => args.includes(name)

const readEntries = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(file))) return []
    const text = yield* fs.readFileString(file)
    const lines = text.split('\n').filter(line => line.trim() !== '')
    return yield* Effect.forEach(lines, line => Schema.decodeUnknownEffect(MemoryEntry)(JSON.parse(line)), { concurrency: 'unbounded' })
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const host = yield* Host
  const args = yield* (yield* Stdio.Stdio).args
  const repoRoot = path.resolve(path.dirname(yield* path.fromFileUrl(new URL(import.meta.url))), '..', '..', '..')
  const ledgerFile = path.resolve(flag(args, '--ledger') ?? path.join(repoRoot, 'verification', 'bench', 'memory', 'results', 'ledger.jsonl'))
  const candidateFile = flag(args, '--candidate')
  if (candidateFile === undefined)
    return yield* Effect.die(new Error('compare.ts needs --candidate <entries.jsonl>: run `node verification/bench/memory/run.ts --out <file>` first'))
  const pct = Number(flag(args, '--pct') ?? '10')
  const minMb = Number(flag(args, '--min-mb') ?? '5')
  const ledger = yield* readEntries(ledgerFile)
  const candidate = yield* readEntries(path.resolve(candidateFile))
  if (candidate.length === 0) return yield* Effect.die(new Error(`${candidateFile} has no entries`))
  const rows = compareLedger({ ledger, candidate, pct, minMb })
  const format = (value: number | undefined) => (value === undefined ? 'new' : value.toFixed(1))
  const padded = (text: string, width: number) => text.padEnd(width)
  yield* Console.log(`${padded('key', 52)} ${padded('baseline', 9)} ${padded('current', 8)} ${padded('Δ MB', 7)} REGRESSED?`)
  for (const row of rows)
    yield* Console.log(
      `${padded(row.key, 52)} ${padded(format(row.baseline), 9)} ${padded(row.current.toFixed(1), 8)} ${padded(`${row.deltaMb >= 0 ? '+' : ''}${row.deltaMb.toFixed(1)}`, 7)} ${row.regressed ? `YES (> ${pct} % and > ${minMb} MB)` : 'no'}`,
    )
  const regressed = rows.filter(row => row.regressed)
  yield* Console.log(
    regressed.length === 0
      ? `${rows.length} row(s) compared against ${path.relative(repoRoot, ledgerFile)}: no regression (rule: > ${pct} % and > ${minMb} MB)`
      : `${regressed.length} of ${rows.length} row(s) regressed: ${regressed.map(row => row.key).join(', ')}`,
  )
  if (has(args, '--json')) yield* Console.log(JSON.stringify(rows))
  if (regressed.length > 0) yield* host.setExitCode(1)
}).pipe(Effect.provide(NodeServices.layer))

await Effect.runPromise(program)
