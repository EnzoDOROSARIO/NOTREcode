// oxlint-disable-next-line no-restricted-imports -- the trace wraps the Node fs module itself: no Effect service can observe another module's reads
import fs from 'node:fs'
// oxlint-disable-next-line no-restricted-imports -- `syncBuiltinESMExports` is how a wrapped CJS export reaches `import * as fs` callers
import { createRequire, syncBuiltinESMExports } from 'node:module'
// oxlint-disable-next-line no-restricted-imports -- wrapped, never called: a child's reads are invisible here, so a file that starts one over this checkout says so
import childProcess from 'node:child_process'
// oxlint-disable-next-line no-restricted-imports -- same: a worker thread has its own fs module this trace never wrapped
import workerThreads from 'node:worker_threads'
import { Predicate } from 'effect'
import { afterAll, beforeAll } from 'vitest'

/**
 * The inputs a unit test file reads without importing them, traced once on main's full run (owner, 2026-12-07: "an
 * unrecorded input gets recorded"). Vitest records the modules a file imports; this records, per test file, the
 * checkout files it read, the folders it listed and the paths it probed (exists, stat, access — including paths that
 * do not exist yet), the three ways a data file, an added file or a deleted one reaches a test. The selector
 * (`plugins/project-checks/src/test-select.ts`) answers an added, deleted or unrecorded path with the files that read,
 * listed or probed it, where it used to run the whole unit project.
 *
 * Loaded only when `NOTRECODE_TRACE_READS=1` (vitest.config.ts): main-check sets it for its recording run, and no other
 * run pays for it. Each worker wraps `node:fs` once; a call is charged to the test file the worker is running
 * (`__vitest_worker__.filepath`, which Vitest sets before a file's setup, collection and run), so the reads a file makes
 * while importing count too. Each file's trace is written after its last hook, sorted, with checkout-relative paths, to
 * `node_modules/.vitest/reads/<file>.json`; `tooling/land-shard/shard-unit.ts` merges them into `reads.json` beside
 * Vitest's own record. What it cannot see: a child process's reads, a worker thread's, a native addon's (a bundler), and the main process's (config
 * and global setup, which the selector already treats as the toolchain).
 */

declare global {
  // Vitest's per-worker state: `filepath` is the test file the worker is running.
  var __vitest_worker__: { readonly filepath?: string | undefined } | undefined
  var __notrecode_trace_reads__: Map<string, Trace> | undefined
  var __notrecode_trace_reads_wrapped__: boolean | undefined
  var __notrecode_trace_loads__: Loads | undefined
  // Set while another recorder (tooling/vitest/trace-coverage.ts) reads the modules a file loaded: those reads are the
  // recorder's, not the test's.
  var __notrecode_trace_reads_paused__: boolean | undefined
}

interface Trace {
  readonly read: Set<string>
  readonly listed: Set<string>
  readonly probed: Set<string>
  /** A child process or a worker thread that names this checkout, or a native addon that may read files: nothing here sees what it reads. */
  spawned: boolean
}

type Kind = 'read' | 'listed' | 'probed'

/**
 * What shared modules read while they loaded, in this worker. Files share their worker's modules (`isolate: false`), so
 * such a read happens once, under whichever file loads the module first; every later file of the worker depends on it too.
 */
interface Loads extends Trace {
  /** From a file's setup until its first hook: its imports are being evaluated. */
  active: boolean
}

// Vitest runs every worker in the checkout root, so the worker's cwd is the root and a relative path is read against it.
// Not `import.meta.url`: a DOM environment (happy-dom, jsdom) serves this module as `file:///tooling/…`, and 227 web files
// failed their traced run writing to `/node_modules/.vitest/reads` (2026-12-07).
const root = fs.realpathSync.native('.')
const ignored = [`${root}/node_modules/`, `${root}/.git/`, `${root}/.jj/`]

/** `a/./b/../c` → `a/c`, for a path that is already absolute. */
const normalize = (path: string) => {
  const parts: Array<string> = []
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') parts.pop()
    else parts.push(part)
  }
  return `/${parts.join('/')}`
}

/** What a traced call names first: a path, a `file:` URL, a descriptor or a buffer (the last two are not traced). */
type Target = string | URL | number | Uint8Array | undefined

/** The checkout-relative path a call named, or `undefined` for a descriptor, a buffer, or a path outside the checkout. */
const relative = (target: Target) => {
  const text = Predicate.isString(target) ? target : target instanceof URL && target.protocol === 'file:' ? decodeURIComponent(target.pathname) : undefined
  if (text === undefined) return undefined
  const absolute = normalize(text.startsWith('/') ? text : `${root}/${text}`)
  if (absolute !== root && !absolute.startsWith(`${root}/`)) return undefined
  if (ignored.some(prefix => absolute.startsWith(prefix) || `${absolute}/` === prefix)) return undefined
  return absolute === root ? '.' : absolute.slice(root.length + 1)
}

const loads = (globalThis.__notrecode_trace_loads__ ??= { read: new Set(), listed: new Set(), probed: new Set(), spawned: false, active: true })
loads.active = true
beforeAll(() => {
  loads.active = false
})

/** Whether a module other than the test file itself makes the call: only that can be shared. An unreadable stack counts as shared. */
const fromSharedModule = () => {
  const frames = (new Error('trace').stack ?? '')
    .split('\n')
    .filter(line => line.includes(root) && !line.includes('/node_modules/') && !line.includes('/trace-reads.ts'))
  return !/\.test\.tsx?\b/u.test(frames[0] ?? '')
}

const traces = (globalThis.__notrecode_trace_reads__ ??= new Map<string, Trace>())

const traceFor = (key: string) => {
  const known = traces.get(key)
  if (known !== undefined) return known
  const trace: Trace = { read: new Set(loads.read), listed: new Set(loads.listed), probed: new Set(loads.probed), spawned: loads.spawned }
  traces.set(key, trace)
  return trace
}

const charge = (kind: Kind, target: Target) => {
  if (globalThis.__notrecode_trace_reads_paused__ === true) return
  const file = globalThis.__vitest_worker__?.filepath
  const path = relative(target)
  if (file === undefined || path === undefined) return
  const key = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
  traceFor(key)[kind].add(path)
  if (loads.active && !loads[kind].has(path) && fromSharedModule()) loads[kind].add(path)
}

/** Whether any of these values holds this checkout's path; one JSON cannot write (a cycle, a stream) counts as holding it. */
const namesRoot = (values: ReadonlyArray<unknown>) => {
  try {
    return JSON.stringify(values).includes(root)
  } catch {
    return true
  }
}

/** The variables a child gets that this worker does not have: what every child inherits says nothing about this one. */
const ownVariables = (env: NodeJS.ProcessEnv | undefined) => Object.entries(env ?? {}).filter(([name, value]) => process.env[name] !== value)

/**
 * Whether a call's arguments (command, argv, a script's text, its options, the variables it adds) name this checkout. No
 * `cwd` means the worker's, the checkout: a `Worker` has none, so every one counts, whatever its `argv` or `workerData`.
 */
const overCheckout = (args: ReadonlyArray<unknown>) => {
  const options = args.find(
    (arg): arg is { readonly cwd?: unknown; readonly env?: NodeJS.ProcessEnv } => Predicate.isObject(arg) && !Array.isArray(arg) && !(arg instanceof URL),
  )
  const cwd = options?.cwd instanceof URL ? options.cwd.pathname : options?.cwd
  if (!Predicate.isString(cwd) || cwd === root || cwd.startsWith(`${root}/`)) return true
  return namesRoot(args.map(arg => (arg === options ? { ...options, env: ownVariables(options?.env) } : arg)))
}

/** The same function or class, marking the running test file when the child it starts can read this checkout. */
const spawning = <F extends object>(original: F): F => {
  const mark = (args: ReadonlyArray<unknown>) => {
    const file = globalThis.__vitest_worker__?.filepath
    if (file === undefined || !overCheckout(args)) return
    traceFor(file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file).spawned = true
    if (loads.active && fromSharedModule()) loads.spawned = true
  }
  return new Proxy(original, {
    apply: (target, self, args: Array<unknown>) => {
      mark(args)
      // oxlint-disable-next-line antislop/no-reflect-apply -- a Proxy's apply trap forwards a call it cannot type
      return Reflect.apply(target as never, self, args)
    },
    construct: (target, args: Array<unknown>, self) => {
      mark(args)
      return Reflect.construct(target as never, args, self)
    },
  })
}

/** The same function, charging its first argument before every call; a Proxy keeps its properties (`.native`, …). */
const traced = <F extends (...args: Array<never>) => void>(kind: Kind, original: F): F =>
  new Proxy(original, {
    apply: (target, self, args: Array<Target>) => {
      charge(kind, args[0])
      // oxlint-disable-next-line antislop/no-reflect-apply -- a Proxy's apply trap forwards a call it cannot type
      return Reflect.apply(target, self, args)
    },
  })

const syncCalls = [
  ['readFileSync', 'read'],
  ['readFile', 'read'],
  ['createReadStream', 'read'],
  ['openSync', 'read'],
  ['open', 'read'],
  ['readdirSync', 'listed'],
  ['readdir', 'listed'],
  ['opendirSync', 'listed'],
  ['opendir', 'listed'],
  ['existsSync', 'probed'],
  ['statSync', 'probed'],
  ['stat', 'probed'],
  ['lstatSync', 'probed'],
  ['lstat', 'probed'],
  ['accessSync', 'probed'],
  ['access', 'probed'],
  ['realpathSync', 'probed'],
  ['realpath', 'probed'],
] as const
const promiseCalls = [
  ['readFile', 'read'],
  ['open', 'read'],
  ['readdir', 'listed'],
  ['opendir', 'listed'],
  ['stat', 'probed'],
  ['lstat', 'probed'],
  ['access', 'probed'],
  ['realpath', 'probed'],
] as const

/** Given text its caller read through `node:fs`: it opens no file itself. */
const parsesText = /\/@?oxc-parser\//u
/** Vite and what it loads: the cache asks which test files use them (`tooling/cache/run-unit.ts`), since they stay loaded for all. */
const bundles = /\/(?:@rolldown|@oxc-resolver|lightningcss[^/]*|fsevents)\//u
/** The native addons this worker holds: each reads past every call wrapped here, and stays loaded for the worker's later files. */
const addons = () => {
  const held = Object.keys(createRequire(`${root}/package.json`).cache).filter(path => path.endsWith('.node') && !parsesText.test(path))
  const bundlers = held.filter(path => bundles.test(path)).length
  return { bundlers, unknown: held.length - bundlers }
}
const before = addons()

const write = fs.writeFileSync
const mkdir = fs.mkdirSync
const directory = `${root}/node_modules/.vitest/reads`

// A worker loads this file once per test file: the wrap happens the first time only.
if (globalThis.__notrecode_trace_reads_wrapped__ !== true) {
  globalThis.__notrecode_trace_reads_wrapped__ = true
  for (const [name, kind] of syncCalls) Object.defineProperty(fs, name, { value: traced(kind, fs[name]), writable: true, configurable: true })
  for (const [name, kind] of promiseCalls)
    Object.defineProperty(fs.promises, name, { value: traced(kind, fs.promises[name]), writable: true, configurable: true })
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const)
    Object.defineProperty(childProcess, name, { value: spawning(childProcess[name]), writable: true, configurable: true })
  Object.defineProperty(workerThreads, 'Worker', { value: spawning(workerThreads.Worker), writable: true, configurable: true })
  syncBuiltinESMExports()
}

afterAll(() => {
  const file = globalThis.__vitest_worker__?.filepath
  if (file === undefined) return
  const key = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
  const trace = traceFor(key)
  traces.delete(key)
  const held = addons()
  // Nobody checked what an unknown addon reads, so it counts for every file from here on, whichever loaded it.
  if (held.unknown > 0 || held.bundlers > before.bundlers) trace.spawned = true
  const sorted = (paths: Set<string>) => [...paths].sort()
  mkdir(directory, { recursive: true })
  write(
    `${directory}/${key.replaceAll('/', '__')}.json`,
    `${JSON.stringify({ file: key, read: sorted(trace.read), listed: sorted(trace.listed), probed: sorted(trace.probed), spawned: trace.spawned, addons: held.bundlers > 0 })}\n`,
  )
})
