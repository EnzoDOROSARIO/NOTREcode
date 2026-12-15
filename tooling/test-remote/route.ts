/* oxlint-disable antislop/no-export-bag -- one routing seam: the entry point and the tests share the parser, the selection mapping, the fallback and the typecheck worker pick. */
import { Array } from 'effect'
import type { Selection } from '../../plugins/project-checks/src/contracts.ts'
import type { RemoteWorker } from './worker.ts'

/**
 * What one `test:remote` run asks for and where it runs when no worker answers. `unit` is the batch an agent sends off
 * a loaded laptop, so it falls back to this machine; `system` and `acceptance` are heavy enough that running them here
 * is the problem the command exists to avoid, so they keep refusing.
 */

export const usage = [
  'Usage: node --run test:remote -- <unit|system|acceptance> [--typecheck] [--shards N|auto] [--state <file>] [file filters]',
  '       node --run test:remote -- unit --changed [--typecheck]',
  '       node --run test:remote -- typecheck',
  '       node --run test:remote -- preflight',
  '',
  '--changed    the unit files checks.select picks for the stack since fork_point(@ | main@origin)',
  '--typecheck  the whole-repository typecheck too, beside the tests',
  '--shards N   plan N small shards pulled from one work queue as worker slots free up (`auto` sizes the baseline)',
  '--state <f>  write the partial result (reds of finished shards, missing shards) and resume only the missing ones',
  '--durations <f>  recorded per-file times for `--shards auto` (a vitest results.json or path<TAB>ms lines)',
  '--yield-lane <f>  pause a worker while a lander lane file names that host as busy',
  "preflight    every static landing check at once (node --run preflight) on one worker, plus the gate's test plan",
  '             (checks.select files and every tree guard) sharded; green writes .notrecode/preflight/<merged tree>.json,',
  "             the stamp notre landing enqueue asks for (LANDQ_PREFLIGHT_STAMP=0 skips it: the lead's bypass)",
  '',
  'unit runs here when no worker answers; system, acceptance and preflight never do.',
].join('\n')

type Project = 'unit' | 'system' | 'acceptance' | 'preflight' | 'none'

export interface TestRequest {
  readonly project: Project
  readonly typecheck: boolean
  readonly files: ReadonlyArray<string>
  /** `--shards N|auto`: many small shards pulled from the queue instead of one per worker slot. */
  readonly shards?: number | 'auto' | undefined
  /** `--state <file>`: write the partial result here and resume only the shards it lists as missing. */
  readonly stateFile?: string | undefined
  /** `--durations <file>`: recorded per-file times that size `--shards auto`. */
  readonly durations?: string | undefined
  /** `--yield-lane <file>`: pause a worker whose host a lander lane file marks busy. */
  readonly yieldLane?: string | undefined
}

type Parsed = TestRequest & { readonly changed: boolean }

type ParsedRequest = ({ readonly _tag: 'Request' } & Parsed) | { readonly _tag: 'Help' } | { readonly _tag: 'Usage'; readonly message: string }

const projects = new Set(['unit', 'system', 'acceptance'])

export const parseRequest = (argv: ReadonlyArray<string>): ParsedRequest => {
  const [first, ...rest] = argv[0] === '--' ? argv.slice(1) : argv
  if (first === '--help' || first === '-h') return { _tag: 'Help' }
  if (first === 'typecheck' && rest.length === 0) return { _tag: 'Request', project: 'none', typecheck: true, changed: false, files: [] }
  if (first === 'preflight' && Array.isReadonlyArrayEmpty(rest)) return { _tag: 'Request', project: 'preflight', typecheck: false, changed: false, files: [] }
  if (first === undefined || !projects.has(first)) return { _tag: 'Usage', message: 'choose unit, system, acceptance, typecheck or preflight' }
  const files: Array<string> = []
  let changed = false
  let typecheck = false
  let shards: number | 'auto' | undefined
  let stateFile: string | undefined
  let durations: string | undefined
  let yieldLane: string | undefined
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index] ?? ''
    if (arg === '--typecheck') typecheck = true
    else if (arg === '--changed') changed = true
    else if (arg === '--shards') {
      const value = rest[index + 1]
      if (value === undefined) return { _tag: 'Usage', message: '--shards needs a count or `auto`' }
      if (value === 'auto') shards = 'auto'
      else {
        const count = Number(value)
        if (!Number.isInteger(count) || count < 1) return { _tag: 'Usage', message: `--shards ${value} is not a positive whole count or auto` }
        shards = count
      }
      index += 1
    } else if (arg === '--state' || arg === '--durations' || arg === '--yield-lane') {
      const value = rest[index + 1]
      if (value === undefined) return { _tag: 'Usage', message: `${arg} needs a file path` }
      if (arg === '--state') stateFile = value
      else if (arg === '--durations') durations = value
      else yieldLane = value
      index += 1
    } else if (arg.startsWith('-'))
      return { _tag: 'Usage', message: `unknown flag ${arg}: pass only --typecheck, --changed, --shards, --state, --durations, --yield-lane and file filters` }
    else files.push(arg)
  }
  if (changed && (first !== 'unit' || files.length > 0))
    return { _tag: 'Usage', message: '--changed picks unit files itself: use it with unit and no file filters' }
  return {
    _tag: 'Request',
    project: first === 'unit' ? 'unit' : first === 'system' ? 'system' : 'acceptance',
    typecheck,
    changed,
    files,
    ...(shards === undefined ? {} : { shards }),
    ...(stateFile === undefined ? {} : { stateFile }),
    ...(durations === undefined ? {} : { durations }),
    ...(yieldLane === undefined ? {} : { yieldLane }),
  }
}

interface ChosenRun {
  readonly request: TestRequest
  readonly note: string
}

/**
 * What `--changed` runs, from the answer `checks.select` gave: its files, the whole unit project when it chose a full run
 * (no filter is the whole project), and no test at all when the change selects nothing — the typecheck alone, if asked.
 */
export const fromSelection = (input: { readonly request: TestRequest; readonly selection: Selection }): ChosenRun => {
  if (input.selection._tag === 'Full')
    return { request: { ...input.request, files: [] }, note: `[remote] checks.select chose the whole unit project (${input.selection.reason})` }
  if (input.selection.files.length === 0)
    return { request: { ...input.request, project: 'none', files: [] }, note: '[remote] checks.select selected no unit file' }
  return {
    request: { ...input.request, files: input.selection.files },
    note: `[remote] checks.select selected ${input.selection.files.length} unit file${input.selection.files.length === 1 ? '' : 's'}`,
  }
}

type Route = { readonly _tag: 'Local'; readonly note: string } | { readonly _tag: 'Refuse'; readonly message: string }

export const routeWithoutWorkers = (input: { readonly request: TestRequest; readonly reason: string }): Route =>
  input.request.project === 'preflight'
    ? { _tag: 'Refuse', message: `${input.reason}; the preflight (every static landing check at once) never runs on this machine` }
    : input.request.project === 'system' || input.request.project === 'acceptance'
      ? { _tag: 'Refuse', message: `${input.reason}; ${input.request.project} tests never run on this machine` }
      : { _tag: 'Local', note: `[remote] ${input.reason}: running here instead` }

interface LocalStep {
  readonly label: string
  readonly binary: string
  readonly args: ReadonlyArray<string>
}

/** The fallback runs what `node --run check` would: the typecheck of what changed, then the selected unit files. */
export const localSteps = (request: TestRequest): ReadonlyArray<LocalStep> => [
  ...(request.typecheck ? [{ label: 'typecheck', binary: 'node', args: ['tooling/typecheck/main.ts'] }] : []),
  ...(request.project === 'none' || request.project === 'preflight'
    ? []
    : [{ label: request.project, binary: 'node', args: ['node_modules/vitest/vitest.mjs', 'run', '--project', request.project, ...request.files] }]),
]

/** The typecheck is one more job on the roomiest worker, so the shards keep their even split. */
export const typecheckWorker = <W extends RemoteWorker>(workers: ReadonlyArray<W>): W | undefined =>
  workers.reduce<W | undefined>((best, worker) => (best === undefined || worker.slots > best.slots ? worker : best), undefined)
