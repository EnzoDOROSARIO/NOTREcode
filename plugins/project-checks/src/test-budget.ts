import { Array, Effect, Record } from 'effect'
import type { Selection } from './contracts.ts'
import { treeGuardsIn } from './tree-guards.ts'

/**
 * A landing's unit run under a time budget (owner, 2026-12-08: "a landing (a batch of 4) must take 3–6 minutes at most;
 * we don't need to run all these tests every time"). The record says what a test file loaded, not what it checks: a test
 * that boots the runtime loads every built-in plugin, so 863 modules each reach 500 or more unit files and a line over
 * five packages selects 700–2,000 of them (tooling/land-queue/README.md). The gate runs what is closest to
 * the change until the budget is spent; the rest is `deferred` to the whole unit project main-check runs after every push.
 *
 * Order, each tier shortest first:
 * 1. test files the change touched, and files no record knows (Vitest runs a file without a record);
 * 2. the tree guards, which read the tree and so are near every change;
 * 3. the test files of `cutThenRed`, then those an earlier gate refused a line for (`redBefore`);
 * 4. test files that spell a string the change moved (`moved-literals.ts`) or read a changed file (a script, a workflow, a
 *    generated table), those that share it with the fewest first, for `readerShare` of the budget at most;
 * 5. the direct tests (`close`, `related.ts`): those that import a changed module, then those that import a module that does,
 *    or run a changed program, then those that call an operation the change joins or leaves;
 * 6. test files of a workspace package the change touched (`plugins/x`, `apps/y`), then the readers tier 4 had no room for;
 * 7. test files whose own source imports a changed module by name, then those whose own source imports the package that
 *    holds it;
 * 8. the rest;
 * 9. test files no written import connects to the change (`far`, `related.ts`): they boot every plugin.
 *
 * With a wall, tier 5 always runs and spends nothing of `budgetSeconds`, which stays the limit of every weaker link.
 * Before (2026-12-24), a gate that predicted 126 s of its 600 left out 567 direct tests for a budget the changed package's
 * own tests had spent. The predicted wall does not cut them either: it knows no stored passes, so landing 3644 predicted
 * 599 s, left 27 direct tests out and ran for 172 s, with 180 of its 284 files served. The gate's clock stops them
 * (`LAND_DIRECT_DEADLINE`) and names the unfinished ones; `direct.left` names those over `maxFileSeconds`. A direct file
 * that ran in tier 4 for also reading what changed, and one that failed an earlier gate, is not cut either: landing 3890
 * left three such files out on a host whose predicted wall the guards had filled (2026-12-25).
 *
 * Tiers 4 and 6 are in this order because of 54 refused gates of 2026-12 replayed against 191 files that were really red
 * (2026-12-24, calculated on one record): with the readers of a widely shared path first, 32 of the 191 were left to main
 * at 900 s; this order leaves 16.
 *
 * Tiers 1 and 2 always run. A file whose recorded time is over `maxFileSeconds` never runs in a gate whatever its tier:
 * it is deferred and named in `slow`, so the slowest file in a gate is the cap, not a 296 s site build.
 *
 * Each file costs its recorded time plus `fileOverheadSeconds`: Vitest's recorded `duration` leaves out the file's
 * import, transform and setup, 52 % of the lander's worker time (2026-12-08, m1 shard). Without it the first budgeted
 * gate ran 1,862 files for 1,095 recorded s, and its tests step still took 405 s.
 */

/** A recorded time in seconds per test file (main-check's `results.json`), and the time assumed for a file it lacks. */
interface Durations {
  readonly seconds: ReadonlyMap<string, number>
  readonly unknownSeconds: number
}

interface BudgetInput {
  readonly selection: Extract<Selection, { _tag: 'Selected' }>
  /** The paths the change touched, relative to the checkout. */
  readonly changed: ReadonlyArray<string>
  readonly durations: Durations
  /** Test files that were a new red in an earlier gate: they come before the rest of the selection. */
  readonly redBefore?: ReadonlySet<string> | undefined
  /** The seconds tiers 3–9 may spend, the direct tests aside when there is a wall: recorded time plus `fileOverheadSeconds` per file. */
  readonly budgetSeconds: number
  /**
   * A wall-time bound over these hosts instead (owner, 2026-12-13: a gate's tests take at most 10 minutes): the whole
   * run, every tier, is split over the hosts by duration, and what the wall cannot hold is deferred, the direct tests aside. `budgetSeconds` then
   * caps tiers 3–9 on top of it, the direct tests aside.
   */
  readonly wall?: { readonly seconds: number; readonly hosts: ReadonlyArray<TestHost> } | undefined
  readonly maxFileSeconds: number
  /** What one more file costs beyond its recorded time (import, transform, setup). */
  readonly fileOverheadSeconds: number
  /**
   * Leaves tiers 8 and 9 out however much budget is left (default: it fills the budget), and names in `deferred.refill`
   * the ones that would have fitted. For a run an agent waits for: when the record cannot answer, that tier is the whole
   * project, and nothing connects it to the change.
   */
  readonly deferOthers?: boolean | undefined
  /** A test file's source, by path relative to the checkout (`''` when unreadable). */
  readonly text: (file: string) => Effect.Effect<string>
}

/**
 * One test host as the shard plan reads it (`<name> <target> <port> <cores> <max-workers> <speed>` in the lander's shard
 * hosts file): its workers and its speed per worker, in recorded (reference host) seconds per wall second.
 */
interface TestHost {
  readonly name: string
  readonly workers: number
  readonly speed: number
}

/**
 * What share of `workers × speed` a host delivers in a gate: measured 2026-12-07, the whole project (4 745 recorded s) ran
 * sharded over the three fleet hosts (38.8 nominal) in 215 s, 25.6 per second, and the lander alone (19.2 nominal) at 12.7.
 */
const hostEfficiency = 2 / 3

/** Shipping the tree, installing and starting Vitest before the first file runs (the same 2026-12-07 sharded gate). */
const startupSeconds = 40

/** The shard hosts file: one host per line, `#` comments; a line that does not read is skipped, never guessed. */
const parseHosts = (text: string): ReadonlyArray<TestHost> =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '' && !line.startsWith('#'))
    .flatMap(line => {
      const [name = '', , , , workers = '', speed = ''] = line.split(/\s+/u)
      const host = { name, workers: Number(workers), speed: Number(speed) }
      return Number.isFinite(host.workers) && Number.isFinite(host.speed) && host.workers > 0 && host.speed > 0 ? [host] : []
    })

/** Recorded seconds the hosts run per wall second together. */
const capacityOf = (hosts: ReadonlyArray<TestHost>) => hosts.reduce((sum, host) => sum + host.workers * host.speed * hostEfficiency, 0)

/**
 * The files split over the hosts by duration, longest first onto the host that would finish it soonest (LPT), and the
 * wall time that predicts: the startup plus the slowest host's share. Every file is on exactly one host.
 */
const planShards = (input: { readonly files: ReadonlyArray<string>; readonly costOf: (file: string) => number; readonly hosts: ReadonlyArray<TestHost> }) => {
  const loads = input.hosts.map(host => ({ name: host.name, workers: host.workers, rate: host.workers * host.speed * hostEfficiency, files: 0, seconds: 0 }))
  for (const file of [...input.files].sort((left, right) => input.costOf(right) - input.costOf(left) || left.localeCompare(right))) {
    const host = loads.reduce((best, each) => ((each.seconds + input.costOf(file)) / each.rate < (best.seconds + input.costOf(file)) / best.rate ? each : best))
    host.files += 1
    host.seconds += input.costOf(file)
  }
  const wall = loads.reduce((slowest, host) => Math.max(slowest, host.seconds / host.rate), 0)
  return {
    wallSeconds: Math.round(startupSeconds + wall),
    hosts: loads.map(host => ({ name: host.name, workers: host.workers, files: host.files, seconds: Math.round(host.seconds) })),
  }
}

/**
 * Test files that go first when the change selects them: each was red on main, had been selected and cut by the budget,
 * and is cheap. That is also the rule for adding one. These three hold prompt text word for word; they were chosen
 * knowing the answer, from the reds of landing 3287 (2026-12-24), so they prove nothing about reds to come.
 */
const cutThenRed = new Set([
  'plugins/agent-loop/test/compaction.test.ts',
  'plugins/agent-presets/test/agent-presets.test.ts',
  'plugins/runs/test/runs-storage.test.ts',
])

/** How the reason of a file starts that a bounded answer holds only because it holds every file. */
const boundedReason = 'bounded '

/**
 * A refusal as a selection to cut (owner, 2026-12-13: nothing ever selects the whole project): every unit file, each
 * selected because the record could not carry the change, with the reason kept in `bounded`. `budgeted` then runs the
 * touched files and the tree guards first, then the files the record connects to the rest of the change (`refused.why`),
 * and defers what is left to main-check's run after the push.
 */
const boundedFrom = (input: {
  readonly refused: Extract<Selection, { _tag: 'Full' }>
  readonly universe: ReadonlyArray<string>
}): Extract<Selection, { _tag: 'Selected' }> => ({
  _tag: 'Selected',
  files: [...input.universe].sort(),
  recorded: input.universe.length,
  unrecorded: [],
  why: Object.fromEntries(
    input.universe.map(file => [
      file,
      input.refused.why?.[file] ?? [`${boundedReason}${input.refused.reason} ${input.refused.paths.slice(0, 3).join(', ')}`.trim()],
    ]),
  ),
  bounded: { reason: input.refused.reason, paths: input.refused.paths },
})

const unrecordedOverBudget = (files: ReadonlyArray<string>, unknownSeconds: number, budgetSeconds: number) => files.length * unknownSeconds > budgetSeconds

/** The workspace package a path belongs to: its first two segments (`plugins/threads`), or the path itself at the root. */
const packageOf = (path: string) => path.split('/').slice(0, 2).join('/')

const boundedPartialRecord = (input: {
  readonly selection: Extract<Selection, { _tag: 'Selected' }>
  readonly changed: ReadonlyArray<string>
  readonly budgetSeconds: number
  readonly unknownSeconds: number
}): Extract<Selection, { _tag: 'Selected' }> => {
  const { selection } = input
  if (!unrecordedOverBudget(selection.unrecorded, input.unknownSeconds, input.budgetSeconds)) return selection
  const touchedPackages = new Set(input.changed.map(packageOf))
  const unrecorded = new Set(selection.unrecorded)
  const reasons = Record.map(selection.why ?? {}, (why, file) => {
    if (!unrecorded.has(file) || touchedPackages.has(packageOf(file))) return why
    return why.filter(reason => reason !== 'unrecorded')
  })
  const known = Record.filter(reasons, why => why.length > 0)
  const bounded = boundedFrom({
    refused: { _tag: 'Full', reason: 'no-record', paths: [], why: known },
    universe: selection.files,
  })

  return { ...selection, ...bounded }
}

const moduleStem = (path: string) => {
  const base = path.slice(path.lastIndexOf('/') + 1)
  return /\.(ts|tsx|mts|cts|js|mjs)$/u.test(base) && !base.endsWith('.d.ts') && !base.includes('.test.') ? base.replace(/\.[^.]+$/u, '') : undefined
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/** The part of the budget the readers of a changed path may spend before the changed packages' own tests; one always may. */
const readerShare = 0.15

/** The rules that select a file for reading what changed, followed by what it reads. */
const readRules = /^(spells|traced|marks|fallback|probed|folder-loader) (.*)$/su

/** The same for the rules that name no path: the contribution tables and the built web UI are read as a whole. */
const wholeReads: ReadonlySet<string> = new Set(['table-reader', 'web-build'])

/**
 * The strings and paths a file was selected for reading, one key each: a reason joins several with a comma. A rule missing
 * here has no tier of its own: until 2026-12-25 a table reader of 0.3 s came after every other file and was left out.
 */
const readKeysOf = (reasons: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(
    reasons.flatMap(reason => {
      if (wholeReads.has(reason)) return [reason]
      const [, rule, named] = readRules.exec(reason) ?? []
      return rule === undefined || named === undefined ? [] : named.split(', ').map(name => `${rule} ${name}`)
    }),
  )

/**
 * `selection` cut to the budget: `files` is what the gate runs, `deferred` what it leaves to main's full run. Nothing is
 * dropped silently: every selected file is in exactly one of the two.
 */
export const budgeted = Effect.fn('test-select budget')(function* (input: BudgetInput) {
  const { selection, durations } = input
  const secondsOf = (file: string) => durations.seconds.get(file) ?? durations.unknownSeconds
  const costOf = (file: string) => secondsOf(file) + input.fileOverheadSeconds
  const shortestFirst = (files: ReadonlyArray<string>) => [...files].sort((left, right) => secondsOf(left) - secondsOf(right) || left.localeCompare(right))
  const changed = new Set(input.changed)
  const packages = new Set(input.changed.map(packageOf))
  const stems = [...new Set(input.changed.flatMap(path => moduleStem(path) ?? []))].filter(stem => stem !== 'index')
  const importsChanged =
    stems.length === 0 ? undefined : new RegExp(`(?:from|import)\\s*\\(?\\s*['"][^'"]*/(?:${stems.map(escaped).join('|')})(?:\\.[a-z]+)?['"]`, 'u')
  const guards = new Set(treeGuardsIn(selection.files))
  const unrecorded = new Set(selection.unrecorded)
  const slow = selection.files.filter(file => (durations.seconds.get(file) ?? 0) > input.maxFileSeconds)
  const candidates = selection.files.filter(file => !slow.includes(file))

  const always = candidates.filter(file => changed.has(file) || unrecorded.has(file) || guards.has(file))
  const rest = candidates.filter(file => !always.includes(file))
  const cutBefore = rest.filter(file => cutThenRed.has(file))
  const redBefore = rest.filter(file => !cutThenRed.has(file) && input.redBefore?.has(file) === true)
  const readKeys = new Map(rest.map(file => [file, readKeysOf(selection.why?.[file] ?? [])] as const))
  const sharedBy = new Map<string, number>()
  for (const keys of readKeys.values()) for (const key of keys) sharedBy.set(key, (sharedBy.get(key) ?? 0) + 1)
  const readers = rest.filter(file => !cutBefore.includes(file) && !redBefore.includes(file) && (readKeys.get(file)?.size ?? 0) > 0)
  const rarest = (file: string) => Math.min(...[...(readKeys.get(file) ?? [])].map(key => sharedBy.get(key) ?? 0))
  const narrow: Array<string> = []
  let narrowCost = 0
  for (const file of shortestFirst(readers).sort((left, right) => rarest(left) - rarest(right))) {
    if (narrow.length > 0 && narrowCost + costOf(file) > input.budgetSeconds * readerShare) continue
    narrow.push(file)
    narrowCost += costOf(file)
  }
  const first = new Set([...cutBefore, ...redBefore, ...narrow])
  const close = selection.close ?? {}
  const direct = [1, 2, 3].map(distance => rest.filter(file => !first.has(file) && close[file] === distance))
  for (const file of direct.flat()) first.add(file)
  const near = rest.filter(file => !first.has(file) && packages.has(packageOf(file)))
  const wide = readers.filter(file => !first.has(file) && !near.includes(file))
  const pending = rest.filter(file => !first.has(file) && !near.includes(file) && !wide.includes(file))
  const holders = [...packages].flatMap(directory => (/^(?:apps|packages|plugins)\//u.test(directory) ? [`@notrecode/${directory.split('/')[1]}`] : []))
  const texts = new Map(yield* Effect.forEach(pending, file => Effect.map(input.text(file), text => [file, text] as const), { concurrency: 32 }))
  const importers = pending.filter(file => importsChanged?.test(texts.get(file) ?? '') === true)
  const packageImporters = pending.filter(
    file => !importers.includes(file) && holders.some(name => new RegExp(`['"]${escaped(name)}['"/]`, 'u').test(texts.get(file) ?? '')),
  )
  const farthest = new Set(selection.far)
  const last = pending.filter(file => !importers.includes(file) && !packageImporters.includes(file))
  const others = last.filter(file => !farthest.has(file))
  const far = last.filter(file => farthest.has(file))

  // The wall bound in recorded seconds: what the hosts run together after startup, every tier included. The touched
  // files, the unrecorded ones and the guards come first; a wall too short even for them defers the slowest of them too.
  const walled = input.wall !== undefined && Array.isReadonlyArrayNonEmpty(input.wall.hosts)
  const wallSeconds = input.wall === undefined || !walled ? Infinity : Math.max(0, input.wall.seconds - startupSeconds) * capacityOf(input.wall.hosts)
  const run: Array<string> = []
  const deferred = [...slow]
  let total = 0
  for (const file of shortestFirst(always)) {
    if (total + costOf(file) <= wallSeconds) {
      run.push(file)
      total += costOf(file)
    } else deferred.push(file)
  }
  let spent = 0
  if (input.deferOthers === true) deferred.push(...last)
  const fill = [cutBefore, redBefore, narrow, ...direct, near, wide, importers, packageImporters, ...(input.deferOthers === true ? [] : [others, far])]
  const unpaid = new Set(direct.flat())
  // Whichever group a direct file came first in: one that also reads what changed sits with the readers, and pays there.
  const free = new Set(walled ? [...cutBefore, ...redBefore, ...rest.filter(file => close[file] !== undefined)] : [])
  const fits = (file: string) => free.has(file) || (spent + costOf(file) <= input.budgetSeconds && total + costOf(file) <= wallSeconds)
  // In a bounded answer, a file the record connects to the change comes before one that is only part of the sample.
  const sampled = (file: string) =>
    !cutBefore.includes(file) && !redBefore.includes(file) && selection.why?.[file]?.every(reason => reason.startsWith(boundedReason)) === true
  for (const file of fill.flatMap(shortestFirst).sort((left, right) => Number(sampled(left)) - Number(sampled(right)))) {
    if (fits(file)) {
      run.push(file)
      if (!walled || !unpaid.has(file)) spent += costOf(file)
      total += costOf(file)
    } else deferred.push(file)
  }
  // What the budget still had room for, so a red main finds in one of these can be counted against leaving them out.
  const refill: Array<string> = []
  for (const file of input.deferOthers === true ? [others, far].flatMap(shortestFirst) : []) {
    if (!fits(file)) continue
    refill.push(file)
    spent += costOf(file)
    total += costOf(file)
  }
  const runUnrecorded = selection.unrecorded.filter(file => run.includes(file))
  const hosts = input.wall?.hosts ?? []
  const connected = shortestFirst(selection.files.filter(file => close[file] !== undefined)).sort((left, right) => (close[left] ?? 0) - (close[right] ?? 0))
  const out = new Set(deferred)
  const cut: Extract<Selection, { _tag: 'Selected' }> = {
    ...selection,
    ...(connected.length === 0
      ? {}
      : {
          direct: {
            count: connected.length,
            seconds: Math.round(connected.reduce((sum, file) => sum + (durations.seconds.get(file) ?? 0), 0)),
            left: connected.filter(file => out.has(file)),
            untimed: connected.filter(file => !durations.seconds.has(file)),
          },
        }),
    files: run.sort(),
    recorded: run.length - runUnrecorded.length,
    unrecorded: runUnrecorded,
  }
  const answer: Extract<Selection, { _tag: 'Selected' }> = Array.isReadonlyArrayNonEmpty(hosts)
    ? { ...cut, estimate: planShards({ files: run, costOf, hosts }) }
    : cut
  if (deferred.length === 0) return answer
  return {
    ...answer,
    deferred: {
      files: deferred.sort(),
      seconds: Math.round(deferred.reduce((sum, file) => sum + secondsOf(file), 0)),
      slow: slow.sort(),
      budgetSeconds: Math.round(Math.min(input.budgetSeconds, wallSeconds)),
      ...(refill.length === 0 ? {} : { refill: refill.sort() }),
    },
  }
})

/** The shard hosts a wall bound reads, and the plan and the bounded answer built from them. */
export class TestShards {
  static readonly startupSeconds = startupSeconds
  static readonly parseHosts = parseHosts
  static readonly planShards = planShards
  static readonly boundedFrom = boundedFrom
  static readonly boundedPartialRecord = boundedPartialRecord
}
