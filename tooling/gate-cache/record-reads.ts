// oxlint-disable-next-line no-restricted-imports -- the recorder wraps the Node fs module itself: no Effect service can observe another module's reads
import fs from 'node:fs'
// oxlint-disable-next-line no-restricted-imports -- the loader hook sees each module that loads, and `syncBuiltinESMExports` is how a wrapped export reaches `import * as fs` callers
import { registerHooks, syncBuiltinESMExports } from 'node:module'
// oxlint-disable-next-line no-restricted-imports -- wrapped: a Node child is handed this recorder, any other child is one nobody watched
import childProcess from 'node:child_process'
// oxlint-disable-next-line no-restricted-imports -- wrapped: a worker thread has an fs module of its own
import workerThreads from 'node:worker_threads'
import { Predicate } from 'effect'
import { FsCalls, type CallKind, type ReadKind, type Target } from './fs-calls.ts'

/**
 * What one gate really reads of the checkout, so its cache key can be those files instead of every file it might read
 * (`recorded.ts` starts a check with this file preloaded through `NODE_OPTIONS`, and folds the records into a key).
 *
 * Each process writes one record when it exits: the files it read, among them every module it loaded and the
 * `package.json` files that decided how, the folders it listed and the paths it asked for. A Node child is handed the
 * same recorder even when its caller gives it an empty environment, and its parent's record names it, so a child that
 * died without a record is noticed. Whatever nobody watched (another program, a worker thread, a native addon) is named
 * in `unseen`, and a gate with one keeps the key of its declared globs.
 *
 * Plain Node on purpose: it is loaded before the program it watches, in every process of a check.
 */

const variables = { root: 'NOTRECODE_RECORD_READS_ROOT', directory: 'NOTRECODE_RECORD_READS_DIR', id: 'NOTRECODE_RECORD_READS_ID' }
const root = process.env[variables.root] ?? ''
const directory = process.env[variables.directory] ?? ''
const id = process.env[variables.id] ?? ''
const preload = process.env['NODE_OPTIONS'] ?? ''

const seen = { read: new Set<string>(), listed: new Set<string>(), probed: new Set<string>() }
const unseen = new Set<string>()
const children: Array<string> = []

const note = (kind: ReadKind, target: Target) => {
  const path = FsCalls.spelled(target)
  if (path !== undefined) seen[kind].add(path.startsWith('/') ? path : `${process.cwd()}/${path}`)
}

/** The same function or class, calling `before` with its arguments first; a Proxy keeps its properties (`.native`, promisify). */
const watched = <F extends object, A>(original: F, before: (args: Array<A>) => void): F =>
  new Proxy(original, {
    apply: (target, self, args: Array<A>) => {
      before(args)
      // oxlint-disable-next-line antislop/no-reflect-apply -- a Proxy's apply trap forwards a call it cannot type
      return Reflect.apply(target as never, self, args)
    },
    construct: (target, args: Array<A>, self) => {
      before(args)
      return Reflect.construct(target as never, args, self)
    },
  })

const redefine = <F>(value: F) => ({ value, writable: true, configurable: true })
const hiding = (what: string) => () => void unseen.add(what)

const isNode = (command: string) => command === process.execPath || /(?:^|\/)node$/u.test(command)

interface SpawnOptions {
  readonly env?: NodeJS.ProcessEnv | undefined
}

/** `spawn(command, args, options)` of a Node child, which records too; any other child is one nobody watched. */
const spawned = (args: Array<string | ReadonlyArray<string> | SpawnOptions | undefined>) => {
  const [command, argv, options] = args
  if (!Predicate.isString(command) || !isNode(command) || !Array.isArray(argv)) {
    unseen.add(`child ${String(command)}`)
    return
  }
  const child = `${id}.${children.length + 1}`
  children.push(child)
  // SAFETY: the third argument of `spawn` is its options object, and only its `env` is read here.
  const given: SpawnOptions = Predicate.isObject(options) && !Array.isArray(options) ? (options as SpawnOptions) : {}
  const env = { ...(given.env ?? process.env), NODE_OPTIONS: preload, [variables.root]: root, [variables.directory]: directory, [variables.id]: child }
  args[2] = { ...given, env }
}

const write = fs.writeFileSync
const realpath = fs.realpathSync.native
const exists = fs.existsSync
const stat = fs.statSync

const realFolder = (path: string) => {
  try {
    return realpath(path)
  } catch {
    return path
  }
}

/** A copied, linked or moved file was read; what is below such a folder is read where nobody looks. */
const take = (what: string, name: string, args: ReadonlyArray<Target>) => {
  const source = FsCalls.takenFrom({ name, args, cwd: process.cwd(), realFolder })
  if (source === undefined || relative(source) === undefined) return
  const found = stat(source, { throwIfNoEntry: false })
  if (found === undefined) note('probed', source)
  else if (found.isFile()) note('read', source)
  else unseen.add(what)
}

const noting = (what: string, name: string, kind: CallKind) => (args: Array<Target>) => {
  if (kind === 'taken') take(what, name, args)
  else if (kind === 'matched' || kind === 'unknown') unseen.add(what)
  else if (kind !== 'written' && kind !== 'quiet') note(kind, args[0])
}

const wrap = <M extends object>(module: M, called: string) => {
  for (const { name, kind } of FsCalls.kindsOf(Object.keys(module))) {
    // SAFETY: `name` is one of this object's own keys.
    const original = module[name as keyof M]
    if (Predicate.isFunction(original)) Object.defineProperty(module, name, redefine(watched(original, noting(`${called}.${name}`, name, kind))))
  }
}

wrap(fs, 'fs')
wrap(fs.promises, 'fs.promises')
Object.defineProperty(childProcess, 'spawn', redefine(watched(childProcess.spawn, spawned)))
for (const name of ['spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'] as const)
  Object.defineProperty(childProcess, name, redefine(watched(childProcess[name], hiding(`child_process.${name}`))))
Object.defineProperty(workerThreads, 'Worker', redefine(watched(workerThreads.Worker, hiding('a worker thread'))))
const addon = ([, file]: Array<string | object>) => void unseen.add(`addon ${String(file).split('/node_modules/').at(-1) ?? ''}`)
Object.defineProperty(process, 'dlopen', redefine(watched(process.dlopen, addon)))
syncBuiltinESMExports()

registerHooks({
  load: (url, context, next) => {
    if (url.startsWith('file:')) note('read', new URL(url))
    return next(url, context)
  },
})

/** Repository-relative, through the workspace links of `node_modules`; `undefined` outside the checkout or in a package the lockfile pins. */
const relative = (path: string) => {
  const parts: Array<string> = []
  for (const part of path.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }
  let clean = `/${parts.join('/')}`
  if (clean.startsWith(`${root}/`) && clean.includes('/node_modules/') && exists(clean)) clean = realpath(clean)
  if (clean === root) return '.'
  if (!clean.startsWith(`${root}/`)) return undefined
  const inside = clean.slice(root.length + 1)
  return /(?:^|\/)(?:node_modules|\.git|\.jj)(?:\/|$)/u.test(inside) ? undefined : inside
}

process.on('exit', () => {
  const sorted = (paths: Iterable<string>) => [...new Set([...paths].flatMap(path => relative(path) ?? []))].sort()
  const read = sorted(seen.read)
  // Node reads a module's nearest `package.json` inside its loader, past every call wrapped here.
  const manifests = new Set<string>()
  for (const file of read) {
    for (let slash = file.lastIndexOf('/'); slash > 0; slash = file.lastIndexOf('/', slash - 1)) manifests.add(`${file.slice(0, slash)}/package.json`)
  }
  const record = {
    id,
    read: [...new Set([...read, ...manifests])].sort(),
    listed: sorted(seen.listed),
    probed: sorted(seen.probed),
    unseen: [...unseen].sort(),
    children,
  }
  write(`${directory}/${id}.json`, JSON.stringify(record))
})
