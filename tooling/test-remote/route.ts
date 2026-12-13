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
  'Usage: node --run test:remote -- <unit|system|acceptance> [--typecheck] [file filters]',
  '       node --run test:remote -- unit --changed [--typecheck]',
  '       node --run test:remote -- typecheck',
  '       node --run test:remote -- preflight',
  '',
  '--changed    the unit files checks.select picks for the stack since fork_point(@ | main@origin)',
  '--typecheck  the whole-repository typecheck too, beside the tests',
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
  const flag = rest.find(arg => arg.startsWith('-') && arg !== '--typecheck' && arg !== '--changed')
  if (flag !== undefined) return { _tag: 'Usage', message: `unknown flag ${flag}: pass only --typecheck, --changed and file filters` }
  const changed = rest.includes('--changed')
  const files = rest.filter(arg => arg !== '--typecheck' && arg !== '--changed')
  if (changed && (first !== 'unit' || files.length > 0))
    return { _tag: 'Usage', message: '--changed picks unit files itself: use it with unit and no file filters' }
  return {
    _tag: 'Request',
    project: first === 'unit' ? 'unit' : first === 'system' ? 'system' : 'acceptance',
    typecheck: rest.includes('--typecheck'),
    changed,
    files,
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
