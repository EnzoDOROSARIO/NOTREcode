import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { Config, Console, Effect, FileSystem, Option, Schema, Stdio } from 'effect'
import { TestShards } from '@notrecode/project-checks/test-budget'
import { parseDurations } from '../test-remote/durations.ts'
import { FleetMap } from '../test-select/fleet-map.ts'
import { RecordedLists } from './recorded-lists.ts'

/**
 * `node tooling/preflight/related-time.ts --base <rev>`: whether a landing gate has time for every test closely related to
 * the change, said by the small check before the line is queued, and which recorded lists the change reaches. It never fails: it is advice, and says so when it does not know.
 *
 * On 2026-12-24 lines with 1,600 to 2,800 recorded seconds of related tests left 146 to 514 of those files out on one
 * lander, while the faster one ran all of up to 2,986 seconds.
 */

/** The gate's own numbers: `LAND_TEST_WALL` and `LAND_FILE_OVERHEAD` in land-git.sh. */
const limitSeconds = 600
const overheadSeconds = 1
const unknownSeconds = 3
const mostAreas = 5

const Selected = Schema.Struct({
  _tag: Schema.Literal('Selected'),
  files: Schema.Array(Schema.String),
  close: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  why: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  bounded: Schema.optionalKey(Schema.Unknown),
})
const Answer = Schema.fromJsonString(Selected)

const importReason = 'imports '
const areaOf = (path: string) => path.split('/').slice(0, 2).join('/')
const minutes = (seconds: number) => `${String(Math.max(1, Math.round(seconds / 60)))} min`

/** The lines for one selection. `hosts` is the text of the lander's shard hosts file, `seconds` what each test file took. */
const report = (input: {
  readonly selection: Omit<typeof Selected.Type, 'files'>
  readonly seconds: Readonly<Record<string, number>>
  readonly hosts: string
}): ReadonlyArray<string> => {
  if (input.selection.bounded !== undefined) return ['related tests: unknown, the recorded test map cannot say what this change reaches']
  const files = Object.keys(input.selection.close ?? {})
  if (files.length === 0) return ['related tests: none import what changed']
  const secondsOf = (file: string) => input.seconds[file] ?? unknownSeconds
  const sum = (of: ReadonlyArray<string>) => Math.round(of.reduce((total, file) => total + secondsOf(file), 0))
  const untimed = files.filter(file => input.seconds[file] === undefined).length
  const total = `related tests: ${String(files.length)} files, ${String(sum(files))} recorded seconds${untimed === 0 ? '' : ` (${String(untimed)} without a record count ${String(unknownSeconds)} s)`}`
  const hosts = TestShards.parseHosts(input.hosts).map(host => ({
    name: host.name,
    seconds: TestShards.planShards({ files, costOf: file => secondsOf(file) + overheadSeconds, hosts: [host] }).wallSeconds,
  }))
  if (hosts.length === 0) return [`${total}; no lander is listed here, so whether a gate has time for them is unknown`]
  const line = `${total}; expected ${hosts.map(host => `${minutes(host.seconds)} on ${host.name}`).join(', ')}, a gate stops at ${minutes(limitSeconds)}`
  const slow = hosts.filter(host => host.seconds > limitSeconds)
  if (slow.length === 0) return [line]
  // A test counts in every area it is there for, so the sums overlap: what leaves the line with an area is at most its sum.
  const byArea = new Map<string, Array<string>>()
  for (const file of files) {
    const reasons = (input.selection.why?.[file] ?? []).filter(reason => reason.startsWith(importReason))
    for (const area of new Set(reasons.map(reason => areaOf(reason.slice(importReason.length))))) byArea.set(area, [...(byArea.get(area) ?? []), file])
  }
  const areas = [...byArea].map(([area, of]) => ({ area, seconds: sum(of) })).sort((left, right) => right.seconds - left.seconds)
  const named = areas.slice(0, mostAreas).map(each => `${each.area} ${String(each.seconds)} s`)
  const more = areas.length > mostAreas ? `, and ${String(areas.length - mostAreas)} more` : ''
  const split =
    areas.length < 2
      ? 'everything comes from one area, so make the change smaller'
      : `split it by area (seconds each brings, a test can count in several): ${named.join(', ')}${more}`

  return [
    line,
    `too long for ${slow.map(host => host.name).join(', ')}: some related tests would not run there. Queue the line for a faster lander; if none can take it, ${split}`,
  ]
}

export const RelatedTime = { report }

const selected = Effect.fn('preflight related time')(function* (base: string) {
  const fs = yield* FileSystem.FileSystem
  const hostsFile = yield* Config.String('SHARD_HOSTS_FILE').pipe(Config.withDefault(''))
  const hosts = hostsFile === '' ? '' : yield* fs.readFileString(hostsFile).pipe(Effect.orElseSucceed(() => ''))
  const map = yield* FleetMap.ensure('.')
  yield* Console.log(FleetMap.describe(map))
  if (map._tag === 'None') return ['related tests: unknown, there is no recorded test map here']
  const answer = yield* captureProcess({
    command: 'node',
    args: ['tooling/test-select/main.ts', '--base', base, '--json', '--related', '--durations', FleetMap.resultsFile],
    timeout: '4 minutes',
    maxBytes: 32 * 1024 * 1024,
  })
  const selection = Schema.decodeUnknownOption(Answer)(answer.stdout)
  // A refusal (`Full`) is no `Selected`, and neither is a selector that ran out of time.
  if (Option.isNone(selection))
    return [`related tests: unknown, the selection could not say${answer.timedOut ? ' within 4 minutes' : ' what this change reaches'}`]
  const seconds = parseDurations({ text: yield* fs.readFileString(FleetMap.resultsFile).pipe(Effect.orElseSucceed(() => '')), project: 'unit' })

  const lines = report({ selection: selection.value, seconds, hosts })
  // A record that cannot carry the change cannot leave a list out either: without the line every candidate runs.
  return selection.value.bounded === undefined ? [...lines, RecordedLists.reachedLine(selection.value.files)] : lines
})

const program = Effect.gen(function* () {
  const args = yield* (yield* Stdio.Stdio).args
  const base = args[args.indexOf('--base') + 1] ?? 'HEAD^'
  const lines = yield* selected(base).pipe(Effect.catchCause(() => Effect.succeed(['related tests: unknown, their time could not be worked out'])))
  for (const line of lines) yield* Console.log(line)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
