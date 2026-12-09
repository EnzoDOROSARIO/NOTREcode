/**
 * `disk`: what the threads' workspaces and the shared caches cost, what removing them would really free, and the
 * preview a person confirms first. The walk runs in the background; every read answers from the last snapshot and says
 * how old it is. Removal always goes through the operation that owns the item (`workspaces.remove`, pnpm's own prune),
 * never a raw delete of a folder another plugin tracks.
 */

import { contribute, CurrentInvocation, definePlugin, Kernel, whenLoaded } from '@maocode/kernel'
import { exposeTools } from '@maocode/mcp/contracts'
import { contributeUi } from '@maocode/runtime-contracts/ui'
import { migrate } from '@maocode/storage'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Option, Path, Ref, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type DiskConfig,
  type DiskReceipt,
  type DiskReclaimResult,
  type DiskRoot,
  type DiskStore,
  type DiskThread,
  type DiskThreadState,
  type ReclaimKind,
  type DiskUsage,
  DiskFailure,
  DiskReclaimRefused,
  diskHeadroom,
  diskPreview,
  diskReclaim,
  diskRootAssign,
  diskRoots,
  diskScan,
  diskUsage,
} from './contracts.ts'
import { diskExposureEntries } from './exposures.ts'
import { diskUi } from './ui-metadata.ts'
import { previewReclaim, type PreviewThread } from './preview.ts'
import { makeDiskStore, migrations, type DiskSnapshot } from './store.ts'
import { walkRoots, type DiskRootUsage } from './walk.ts'

export interface DiskPluginOptions extends DiskConfig {
  /** Test seam: run the walk inside `disk.scan` and `disk.usage` instead of a background fiber, so a test needs no polling. */
  readonly inlineScan?: boolean | undefined
}

const defaultFloorBytes = 15 * 1024 ** 3
const defaultPercentFloor = 5
const defaultStaleAfterMs = 10 * 60_000
const defaultLiveWriteMs = 10 * 60_000
const defaultMaxFiles = 2_000_000

const WorkspaceRow = Schema.Struct({ thread: Schema.String, path: Schema.String, project: Schema.String })
const ThreadRow = Schema.Struct({ id: Schema.String, title: Schema.String })
const ProcessRow = Schema.Struct({ name: Schema.String, cwd: Schema.String, status: Schema.String })
const HostDisk = Schema.Struct({ disk: Schema.NullOr(Schema.Struct({ path: Schema.String, totalBytes: Schema.Number, availableBytes: Schema.Number })) })
const ThreadListAnswer = Schema.Struct({ threads: Schema.Array(ThreadRow) })
const WorkspaceList = Schema.Array(WorkspaceRow)
const ProcessList = Schema.Array(ProcessRow)

const dfLine = (text: string): { totalBytes: number; availableBytes: number } | null => {
  const line = text
    .split('\n')
    .map(row => row.trim())
    .find(row => row !== '' && !row.startsWith('Filesystem') && row.split(/\s+/u).length >= 6)
  if (line === undefined) return null
  const columns = line.split(/\s+/u)
  const total = Number(columns[1])
  const available = Number(columns[3])
  if (!Number.isFinite(total) || !Number.isFinite(available)) return null
  return { totalBytes: total * 1024, availableBytes: available * 1024 }
}

const inside = (candidate: string, root: string): boolean => candidate === root || candidate.startsWith(root.endsWith('/') ? root : `${root}/`)

const decodeOr = <A>(option: Option.Option<unknown>, schema: Schema.Codec<A, unknown>): A | undefined => {
  if (Option.isNone(option)) return undefined
  const decoded = Schema.decodeUnknownOption(schema)(option.value)
  return Option.isNone(decoded) ? undefined : decoded.value
}

const env = (key: string): string | undefined => globalThis.process?.env?.[key]

export const makeDiskPlugin = (options: DiskPluginOptions = {}) =>
  definePlugin({
    id: 'disk',
    version: '0.1.0',
    operations: [diskUsage, diskScan, diskPreview, diskReclaim, diskHeadroom, diskRoots, diskRootAssign],
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'disk', migrations })
      const store = makeDiskStore(sql)

      const configuredHome = env('MAOCODE_HOME')
      const home = configuredHome !== undefined && configuredHome !== '' ? configuredHome : (env('HOME') ?? '/')
      const settings = {
        floorBytes: options.floorBytes ?? defaultFloorBytes,
        percentFloor: options.percentFloor ?? defaultPercentFloor,
        warn: options.warn ?? true,
        scan: options.scan ?? true,
        staleAfterMs: options.staleAfterMs ?? defaultStaleAfterMs,
        liveWriteMs: options.liveWriteMs ?? defaultLiveWriteMs,
        maxFiles: options.maxFiles ?? defaultMaxFiles,
        includeCaches: options.includeCaches ?? true,
      }
      const configuredRoots = yield* Ref.make(options.roots ?? [])

      const run = (command: string, args: ReadonlyArray<string>): Effect.Effect<string | undefined> =>
        Effect.scoped(Effect.gen(function* () {
          const handle = yield* spawner
            .spawn(ChildProcess.make(command, [...args], { stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', forceKillAfter: '1 second' }))
            .pipe(Effect.option)
          if (Option.isNone(handle)) return undefined
          const collected = yield* Effect.all(
            [
              handle.value.stdout.pipe(
                Stream.decodeText(),
                Stream.runFold(
                  () => '',
                  (text, chunk) => (text.length >= 4096 ? text : text + chunk),
                ),
              ),
              handle.value.exitCode,
            ],
            { concurrency: 'unbounded' },
          ).pipe(Effect.option, Effect.scoped)
          if (Option.isNone(collected)) return undefined
          const [stdout, exitCode] = collected.value
          return Number(exitCode) === 0 ? stdout : undefined
        })).pipe(Effect.catch(() => Effect.succeed(undefined)))

      const volume = (): Effect.Effect<{ path: string; totalBytes: number; availableBytes: number }, DiskFailure, Kernel> =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const host = yield* kernel.invokeEncoded('host.metrics', {}).pipe(Effect.option)
          const decoded = decodeOr(host, HostDisk)
          const disk = decoded?.disk
          if (disk !== null && disk !== undefined) return { path: disk.path, totalBytes: disk.totalBytes, availableBytes: disk.availableBytes }
          const text = yield* run('df', ['-Pk', home])
          const parsed = text === undefined ? null : dfLine(text)
          if (parsed === null)
            return yield* new DiskFailure({
              message: 'the free space of this machine could not be read',
              hint: 'Load the host-monitor built-in (it answers `host.metrics`), or check that `df` answers in a shell on this machine.',
            })
          return { path: home, ...parsed }
        })

      const titleMap = () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel.invokeEncoded('threads.list', { includeArchived: true, limit: 200 }).pipe(Effect.option)
          const decoded = decodeOr(answer, ThreadListAnswer)
          return new Map((decoded?.threads ?? []).map(thread => [thread.id, thread.title]))
        })

      const knownCaches = () =>
        Effect.gen(function* () {
          const roots: Array<DiskRoot> = []
          const stores: Array<DiskStore> = []
          if (!settings.includeCaches) return { roots, stores }
          const storePath = (yield* run('pnpm', ['store', 'path']))?.trim().split('\n')[0]?.trim()
          if (storePath !== undefined && storePath !== '') {
            roots.push({ id: 'cache:pnpm-store', path: storePath, label: 'pnpm store', kind: 'store', source: 'cache' })
            stores.push({
              id: 'cache:pnpm-store',
              label: 'pnpm store',
              path: storePath,
              kind: 'package-store',
              sizeBytes: 0,
              reclaimableBytes: null,
              owner: 'pnpm store prune',
              hint: 'Removes packages no project uses; a later install downloads them again. Its own prune reports what it freed.',
            })
          }
          const compileCache = path.join(home, 'cache', 'node-compile')
          if (yield* fs.exists(compileCache).pipe(Effect.orElseSucceed(() => false))) {
            roots.push({ id: 'cache:node-compile', path: compileCache, label: 'Node compile cache', kind: 'store', source: 'cache' })
            stores.push({
              id: 'cache:node-compile',
              label: 'Node compile cache',
              path: compileCache,
              kind: 'compile-cache',
              sizeBytes: 0,
              reclaimableBytes: null,
              owner: 'a safe delete',
              hint: 'Node rebuilds it on the next run; deleting it costs one slower start.',
            })
          }
          return { roots, stores }
        })

      const workspaceRows = () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel.invokeEncoded('workspaces.list', {}).pipe(Effect.option)
          return decodeOr(answer, WorkspaceList) ?? []
        })

      const resolveRoots = () =>
        Effect.gen(function* () {
          const [workspaces, titles, caches, configured] = yield* Effect.all([workspaceRows(), titleMap(), knownCaches(), Ref.get(configuredRoots)], {
            concurrency: 'unbounded',
          })
          const workspaceRoots = workspaces.map(
            (row): DiskRoot => ({
              id: `workspace:${row.thread}`,
              path: row.path,
              label: titles.get(row.thread) ?? row.project.split('/').filter(part => part !== '').at(-1) ?? row.thread,
              kind: 'thread',
              source: 'workspace',
              thread: row.thread,
            }),
          )
          const configRoots = configured.map(
            (root): DiskRoot => ({
              id: `config:${root.path}`,
              path: root.path,
              label: root.label ?? (root.path.split('/').filter(part => part !== '').at(-1) ?? root.path),
              kind: root.kind ?? 'other',
              source: 'config',
            }),
          )
          return [...workspaceRoots, ...configRoots, ...caches.roots]
        })

      const processes = () =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const answer = yield* kernel.invokeEncoded('processes.list', {}).pipe(Effect.option)
          return decodeOr(answer, ProcessList) ?? []
        })

      const scanState = yield* Ref.make<{ state: DiskUsage['scan']['state']; startedAt: number | null }>({ state: 'idle', startedAt: null })
      const scanning = yield* Ref.make(false)

      const runningProcess = (rows: ReadonlyArray<{ name: string; cwd: string; status: string }>, rootPath: string): string | null =>
        rows.find(row => row.status === 'running' && inside(row.cwd, rootPath))?.name ?? null

      const livenessState = (thread: DiskThread, running: string | null, now: number): DiskThreadState => {
        if (running !== null) return 'running'
        if (thread.lastWriteAt === null) return 'unknown'
        return now - thread.lastWriteAt < settings.liveWriteMs ? 'idle' : 'stale'
      }

      const withLiveness = (threads: ReadonlyArray<DiskThread>, rows: ReadonlyArray<{ name: string; cwd: string; status: string }>, now: number): ReadonlyArray<DiskThread> =>
        threads.map(thread => {
          const running = runningProcess(rows, thread.path)
          const state = livenessState(thread, running, now)
          if (running !== null) return { ...thread, state, blocked: `${running} is running in this workspace` }
          if (state === 'idle')
            return {
              ...thread,
              state,
              blocked: `written ${Math.max(1, Math.round((now - (thread.lastWriteAt ?? now)) / 60_000))} minutes ago`,
            }
          return { ...thread, state, blocked: null }
        })

      const buildThreads = (
        roots: ReadonlyArray<DiskRootUsage>,
        titles: ReadonlyMap<string, string>,
        rows: ReadonlyArray<{ name: string; cwd: string; status: string }>,
        now: number,
      ): ReadonlyArray<DiskThread> => {
        const threads = roots
          .filter(usage => usage.root.kind === 'thread' && usage.root.thread !== undefined)
          .map(
            (usage): DiskThread => ({
              thread: usage.root.thread ?? '',
              title: titles.get(usage.root.thread ?? '') ?? usage.root.label,
              rootId: usage.root.id,
              path: usage.root.path,
              state: 'unknown',
              blocked: null,
              sizeBytes: usage.sizeBytes,
              allocatedBytes: usage.sizeBytes,
              uniqueBytes: usage.uniqueBytes,
              sharedBytes: usage.sharedBytes,
              roles: usage.roles,
              lastWriteAt: usage.lastWriteMs,
            }),
          )
        return withLiveness(threads, rows, now)
      }

      const storesOf = (roots: ReadonlyArray<DiskRootUsage>, known: ReadonlyArray<DiskStore>): ReadonlyArray<DiskStore> =>
        known.map(storeRow => {
          const usage = roots.find(entry => entry.root.id === storeRow.id)
          return usage === undefined ? storeRow : { ...storeRow, sizeBytes: usage.sizeBytes }
        })

      const unattributedOf = (roots: ReadonlyArray<DiskRootUsage>): DiskSnapshot['unattributed'] =>
        roots
          .filter(usage => usage.root.kind === 'other' || usage.root.kind === 'artifacts')
          .map(usage => ({
            path: usage.root.path,
            label: usage.root.label,
            sizeBytes: usage.sizeBytes,
            hint: 'No plugin or thread claims this folder. “Assign this folder…” adds it as a labelled root.',
          }))

      const accuracyOf = () =>
        Effect.gen(function* () {
          if (globalThis.process?.platform !== 'linux')
            return {
              accuracy: 'estimated' as const,
              uncertainty: 'this volume can share bytes between copies (APFS clones), which a walk cannot see; unique sizes are an upper bound',
            }
          const text = yield* run('stat', ['-f', '-c', '%T', home])
          const type = text?.trim().toLowerCase() ?? ''
          return type.includes('btrfs') || type.includes('apfs') || type.includes('overlay')
            ? {
                accuracy: 'estimated' as const,
                uncertainty: `the filesystem ${type} can share bytes between copies (reflinks), which a walk cannot see; unique sizes are an upper bound`,
              }
            : { accuracy: 'exact' as const, uncertainty: null }
        })

      const runScan = () =>
        Effect.gen(function* () {
          const startedAt = Date.now()
          yield* Ref.set(scanState, { state: 'running', startedAt })
          const [roots, rows, titles, caches] = yield* Effect.all([resolveRoots(), processes(), titleMap(), knownCaches()], { concurrency: 'unbounded' })
          const walk = yield* walkRoots({ roots, maxFiles: settings.maxFiles }).pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.provideService(Path.Path, path),
          )
          const now = Date.now()
          const accuracy = yield* accuracyOf()
          const snapshot: DiskSnapshot = {
            at: now,
            elapsedMs: walk.elapsedMs,
            files: walk.files,
            dirs: walk.dirs,
            truncated: walk.truncated,
            accuracy: accuracy.accuracy,
            uncertainty: accuracy.uncertainty,
            roots: walk.roots,
            threads: buildThreads(walk.roots, titles, rows, now),
            stores: storesOf(walk.roots, caches.stores),
            unattributed: unattributedOf(walk.roots),
            errors: walk.errors,
          }
          yield* store.save(snapshot, walk.links)
          yield* Ref.set(scanState, { state: snapshot.errors.length > 0 || snapshot.truncated ? 'partial' : 'done', startedAt })
        }).pipe(
          Effect.catch(cause =>
            Effect.gen(function* () {
              yield* Ref.set(scanState, { state: 'failed', startedAt: null })
              yield* Effect.logWarning('the disk walk failed; the previous snapshot stays', cause)
            }),
          ),
          Effect.ensuring(Ref.set(scanning, false)),
        )

      const startScan = () =>
        Effect.gen(function* () {
          const busy = yield* Ref.get(scanning)
          if (busy) {
            const current = yield* Ref.get(scanState)
            return { state: current.state, startedAt: current.startedAt ?? Date.now() }
          }
          yield* Ref.set(scanning, true)
          const startedAt = Date.now()
          yield* Ref.set(scanState, { state: 'queued', startedAt })
          if (options.inlineScan === true) {
            yield* runScan()
            const finished = yield* Ref.get(scanState)
            return { state: finished.state, startedAt: finished.startedAt ?? startedAt }
          }
          yield* Effect.forkDetach(runScan())
          return { state: 'queued' as const, startedAt }
        })

      const floorOf = (volumeValue: { totalBytes: number }) => Math.max(settings.floorBytes, Math.round((volumeValue.totalBytes * settings.percentFloor) / 100))

      const usage = (): Effect.Effect<DiskUsage, DiskFailure, Kernel> =>
        Effect.gen(function* () {
          const volumeValue = yield* volume()
          const roots = yield* resolveRoots()
          const loaded = yield* store.load()
          if (loaded === undefined && settings.scan) yield* startScan()
          const snapshot = loaded ?? (yield* store.load())
          const ledger = yield* store.ledger()
          if (snapshot === undefined) {
            const current = yield* Ref.get(scanState)
            return {
              volume: { ...volumeValue, floorBytes: floorOf(volumeValue) },
              threads: [],
              stores: [],
              unattributed: [],
              scan: {
                state: current.state,
                mode: 'cached',
                at: null,
                startedAt: current.startedAt,
                elapsedMs: null,
                files: 0,
                dirs: 0,
                roots: roots.map(root => ({ rootId: root.id, at: null })),
                errors: [],
                truncated: false,
                accuracy: 'estimated',
                uncertainty: 'nothing has been walked yet',
              },
              ledger,
              roots,
            }
          }
          const now = Date.now()
          const stale = now - snapshot.at > settings.staleAfterMs
          if (stale && settings.scan) yield* startScan()
          const rows = yield* processes()
          const current = yield* Ref.get(scanState)
          return {
            volume: { ...volumeValue, floorBytes: floorOf(volumeValue) },
            threads: withLiveness(snapshot.threads, rows, now),
            stores: snapshot.stores,
            unattributed: snapshot.unattributed,
            scan: {
              state: current.state === 'idle' ? (stale ? 'partial' : 'done') : current.state,
              mode: 'cached',
              at: snapshot.at,
              startedAt: current.startedAt,
              elapsedMs: snapshot.elapsedMs,
              files: snapshot.files,
              dirs: snapshot.dirs,
              roots: roots.map(root => ({ rootId: root.id, at: snapshot.roots.some(usageRow => usageRow.root.id === root.id) ? snapshot.at : null })),
              errors: snapshot.errors,
              truncated: snapshot.truncated,
              accuracy: snapshot.accuracy,
              uncertainty: snapshot.uncertainty,
            },
            ledger,
            roots,
          }
        })

      const previewOf = (kind: ReclaimKind, ids: ReadonlyArray<string>): Effect.Effect<DiskReceipt, DiskFailure, Kernel> =>
        Effect.gen(function* () {
          if (kind !== 'thread-workspace' && kind !== 'store-prune')
            return yield* new DiskFailure({
              message: `${kind} is not reclaimable yet`,
              hint: 'Reclaim a whole thread workspace or a shared store: `mao disk preview --kind thread-workspace --id <thread>`.',
            })
          const snapshot = yield* store.load()
          if (snapshot === undefined)
            return yield* new DiskFailure({
              message: 'nothing has been walked yet, so there is no preview to show',
              hint: 'Run `mao disk scan`, or open the Storage panel once so the first walk starts.',
            })
          const rows = yield* processes()
          const threads = withLiveness(snapshot.threads, rows, Date.now())
          const links = yield* store.links()
          const previewThreads = threads.map(
            (thread): PreviewThread => ({
              thread: thread.thread,
              title: thread.title,
              rootId: thread.rootId,
              path: thread.path,
              state: thread.state,
              lastWriteAt: thread.lastWriteAt,
              sizeBytes: thread.sizeBytes,
              uniqueBytes: thread.uniqueBytes,
              runningProcess: runningProcess(rows, thread.path),
            }),
          )
          return previewReclaim({
            kind,
            ids,
            roots: snapshot.roots,
            links,
            threads: previewThreads,
            stores: snapshot.stores,
            now: Date.now(),
            scannedAt: snapshot.at,
            staleAfterMs: settings.staleAfterMs,
            liveWriteMs: settings.liveWriteMs,
          })
        })

      const reclaim = (input: { kind: ReclaimKind; ids: ReadonlyArray<string>; expectedFreeBytes: number }) =>
        Effect.gen(function* () {
          if (input.kind !== 'thread-workspace' && input.kind !== 'store-prune')
            return yield* new DiskReclaimRefused({
              reason: 'failed',
              message: `${input.kind} is not reclaimable yet`,
              hint: 'Reclaim a whole thread workspace or a shared store: `mao disk reclaim --kind thread-workspace --id <thread> --yes`.',
            })
          const invocation = yield* CurrentInvocation
          if (invocation.participant.kind !== 'human')
            return yield* new DiskReclaimRefused({
              reason: 'not-a-person',
              message: 'only a person can remove a thread workspace',
              hint: 'Ask the person to run it: `mao disk reclaim --kind thread-workspace --id <thread>` or the Storage panel’s Reclaim button.',
            })
          const receipt = yield* previewOf(input.kind, input.ids).pipe(
            Effect.catch(error =>
              Effect.fail(
                new DiskReclaimRefused({ reason: 'failed', message: error.message, hint: error.hint }),
              ),
            ),
          )
          if (receipt.expectedFreeBytes !== input.expectedFreeBytes)
            return yield* new DiskReclaimRefused({
              reason: 'expected-bytes',
              message: `the selection changed since the preview: it would free ${receipt.expectedFreeBytes} bytes now, not ${input.expectedFreeBytes}`,
              hint: 'Preview again and confirm the new receipt.',
            })
          if (receipt.items.length === 0)
            return yield* new DiskReclaimRefused({
              reason: 'live',
              message: 'nothing in the selection can be reclaimed now',
              hint: receipt.skipped[0]?.action ?? 'Preview again once the sessions using it have gone idle.',
            })
          const kernel = yield* Kernel
          const before = yield* volume().pipe(
            Effect.catch(error => Effect.fail(new DiskReclaimRefused({ reason: 'failed', message: error.message, hint: error.hint }))),
          )
          const removed: Array<{ id: string; label: string; bytes: number }> = []
          const failed: Array<{ id: string; label: string; reason: string; hint: string }> = []
          // One item at a time: each removal is reported on its own, and a failed one must not stop the others.
          // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- per-item receipts are the point
          for (const item of receipt.items) {
            if (input.kind === 'thread-workspace') {
              const answer = yield* kernel.invokeEncoded('workspaces.remove', { thread: item.id, confirm: true }).pipe(Effect.result)
              if (answer._tag === 'Success') removed.push({ id: item.id, label: item.label, bytes: item.uniqueBytes })
              else
                failed.push({
                  id: item.id,
                  label: item.label,
                  reason: answer.failure._tag,
                  hint: 'Integrate or snapshot its work first: removing a workspace refuses one with unintegrated changes.',
                })
              continue
            }
            const text = yield* run('pnpm', ['store', 'prune'])
            if (text === undefined) failed.push({ id: item.id, label: item.label, reason: 'pnpm store prune did not answer', hint: 'Run `pnpm store prune` in a shell to see the error.' })
            else removed.push({ id: item.id, label: item.label, bytes: item.uniqueBytes })
          }
          const after = yield* volume().pipe(
            Effect.catch(error => Effect.fail(new DiskReclaimRefused({ reason: 'failed', message: error.message, hint: error.hint }))),
          )
          const freedBytes = Math.max(0, after.availableBytes - before.availableBytes)
          const promisedBytes = receipt.expectedFreeBytes
          yield* store.appendLedger({ at: Date.now(), kind: input.kind, items: removed.length, promisedBytes, freedBytes })
          const result: DiskReclaimResult = { kind: input.kind, removed, failed, promisedBytes, freedBytes }
          return result
        })

      const headroom = (needBytes: number) =>
        Effect.gen(function* () {
          const volumeValue = yield* volume()
          const snapshot = yield* store.load()
          const floor = floorOf(volumeValue)
          const idle = (snapshot?.threads ?? []).filter(thread => thread.state === 'idle' || thread.state === 'stale')
          const reclaimableIdleBytes = (snapshot?.roots ?? [])
            .filter(usageRow => idle.some(thread => thread.rootId === usageRow.root.id))
            .reduce((sum, usageRow) => sum + usageRow.uniqueBytes, 0)
          const fits = volumeValue.availableBytes - needBytes > floor
          const candidate = idle.toSorted((left, right) => right.uniqueBytes - left.uniqueBytes)[0]
          return {
            fits,
            availableBytes: volumeValue.availableBytes,
            floorBytes: floor,
            reclaimableIdleBytes,
            suggestion:
              fits || candidate === undefined
                ? null
                : `Reclaim “${candidate.title}” (${Math.max(1, Math.round(candidate.uniqueBytes / 1024 ** 2))} MB, ${candidate.state}) to make room; \`mao disk preview --id ${candidate.thread}\` shows the receipt.`,
          }
        })

      const assignRoot = (input: { path: string; label?: string; kind?: DiskRoot['kind'] }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const absolute = path.resolve(input.path)
          const current = yield* Ref.get(configuredRoots)
          const base = { path: absolute }
          const withLabel = input.label === undefined ? base : { ...base, label: input.label }
          const rootSetting = input.kind === undefined ? withLabel : { ...withLabel, kind: input.kind }
          const next = [...current.filter(root => root.path !== absolute), rootSetting]
          const answer = yield* kernel.invokeEncoded('config.set', { key: 'disk.roots', value: next, scope: 'installation' }).pipe(Effect.option)
          if (Option.isNone(answer))
            return yield* new DiskFailure({
              message: 'the new root could not be saved',
              hint: 'Load the config built-in (it serves `config.set`), or run `mao config set disk.roots <json>` with the roots you want.',
            })
          yield* Ref.set(configuredRoots, next)
          return {
            root: {
              id: `config:${absolute}`,
              path: absolute,
              label: input.label ?? (absolute.split('/').filter(part => part !== '').at(-1) ?? absolute),
              kind: input.kind ?? ('other' as const),
              source: 'config' as const,
            },
          }
        })

      return [
        contribute(diskRoots).impl({ name: 'plugins', strength: 'default', run: () => Effect.map(resolveRoots(), roots => ({ roots })) }),
        contribute(diskUsage).impl({ name: 'snapshot', strength: 'default', run: () => usage().pipe(Effect.withSpan('disk usage read')) }),
        contribute(diskScan).impl({ name: 'background', strength: 'default', run: () => startScan() }),
        contribute(diskPreview).impl({
          name: 'receipt',
          strength: 'default',
          run: input => previewOf(input.kind, input.ids),
        }),
        contribute(diskReclaim).impl({
          name: 'owner-operations',
          strength: 'default',
          run: input => reclaim({ kind: input.kind, ids: input.ids, expectedFreeBytes: input.expectedFreeBytes }),
        }),
        contribute(diskHeadroom).impl({ name: 'volume', strength: 'default', run: input => headroom(input.needBytes) }),
        contribute(diskRootAssign).impl({ name: 'config', strength: 'default', run: input => assignRoot(input) }),
        contributeUi({ plugin: 'disk', entries: diskUi }),
        whenLoaded(exposeTools({ name: 'disk', entries: diskExposureEntries })),
      ]
    }),
  })
