import { Schema } from 'effect'

/**
 * Exclusive CPU time from one V8 `.cpuprofile`, bucketed by owner (a package, plugin, app, tooling directory, a
 * dependency, `node`) and ranked by source frame.
 *
 * A profile lists the nodes it sampled, the node each sample landed in and the microseconds between samples. Charging
 * sample `i` the `timeDeltas[i + 1]` before it is the DevTools convention: the delta recorded at sample `i` is the time
 * that elapsed *before* it, so the interval a sample covers is the next one, and the last sample covers nothing. Self
 * time is the whole point: a node's inclusive stack is not what it cost, so nothing here adds a child's time to its
 * parent's.
 */

export const CpuProfile = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      callFrame: Schema.Struct({
        functionName: Schema.String,
        url: Schema.String,
        lineNumber: Schema.Number,
        columnNumber: Schema.Number,
      }),
      children: Schema.optionalKey(Schema.Array(Schema.Number)),
    }),
  ),
  startTime: Schema.Number,
  endTime: Schema.Number,
  samples: Schema.Array(Schema.Number),
  timeDeltas: Schema.Array(Schema.Number),
})

export type CpuProfile = Schema.Schema.Type<typeof CpuProfile>

/** The frames V8 itself imposes, which have no source line and are named by the profiler rather than by a file. */
const synthetic = new Set(['(garbage collector)', '(idle)', '(program)', '(root)'])

/**
 * The owner of one call frame's time: a workspace package, plugin, app or tooling directory; a `node_modules`
 * dependency (`@scope/name` keeps both segments); one of V8's own frames by its name; any other Node internal `node`;
 * and `other` for anything else, which no bucket explains.
 */
export const ownerOf = (url: string, root: string, functionName = ''): string => {
  const file = url.startsWith('file://') ? url.slice('file://'.length) : url
  const dependency = file.lastIndexOf('node_modules/')
  if (dependency >= 0) {
    const [first, second] = file.slice(dependency + 'node_modules/'.length).split('/')
    if (first === undefined) return 'other'
    return first.startsWith('@') ? `${first}/${second ?? ''}` : first
  }
  const relative = file.startsWith(`${root}/`) ? file.slice(root.length + 1) : file
  const owned = /^(packages|plugins|apps|tooling)\/([^/]+)\//u.exec(relative)
  if (owned !== null) return owned.slice(1, 3).join('/')
  if (url.startsWith('node:')) return synthetic.has(functionName) ? functionName : 'node'
  return synthetic.has(functionName) ? functionName : 'other'
}

interface OwnerShare {
  readonly owner: string
  readonly selfMillis: number
  readonly share: number
}

interface FrameShare {
  readonly frame: string
  readonly owner: string
  readonly selfMillis: number
}

export interface Attribution {
  readonly totalMillis: number
  readonly idleMillis: number
  readonly owners: ReadonlyArray<OwnerShare>
  readonly frames: ReadonlyArray<FrameShare>
}

/** Microseconds to milliseconds at the tenth a person reads; `5.25` ms is `5.3`, and a total is a sum of these. */
const millis = (micros: number): number => Math.round(micros / 100) / 10

const thousandths = (value: number): number => Math.round(value * 1000) / 1000

/**
 * Self time per owner and per frame from a decoded profile. `share` divides by busy time — sampled wall time minus
 * `(idle)` — because an idle sample is time the command never used and must not dilute a cost.
 */
export const attribute = (input: { readonly profile: CpuProfile; readonly root: string; readonly top: number }): Attribution => {
  const frames = new Map(input.profile.nodes.map(node => [node.id, node]))
  const selfMicros = new Map<number, number>()
  for (const [index, id] of input.profile.samples.entries()) {
    const delta = index + 1 < input.profile.timeDeltas.length ? (input.profile.timeDeltas[index + 1] ?? 0) : 0
    selfMicros.set(id, (selfMicros.get(id) ?? 0) + delta)
  }
  let totalMicros = 0
  const byOwner = new Map<string, number>()
  for (const [id, micros] of selfMicros) {
    totalMicros += micros
    const node = frames.get(id)
    if (node === undefined) continue
    const owner = ownerOf(node.callFrame.url, input.root, node.callFrame.functionName)
    byOwner.set(owner, (byOwner.get(owner) ?? 0) + micros)
  }
  const totalMillis = millis(totalMicros)
  const idleMillis = millis(byOwner.get('(idle)') ?? 0)
  const busyMillis = totalMillis - idleMillis
  const owners = [...byOwner]
    .map(([owner, micros]) => ({
      owner,
      selfMillis: millis(micros),
      share: busyMillis <= 0 ? 0 : thousandths(millis(micros) / busyMillis),
    }))
    .sort((left, right) => right.selfMillis - left.selfMillis || (left.owner < right.owner ? -1 : left.owner > right.owner ? 1 : 0))
  const ranked = [...selfMicros]
    .flatMap(([id, micros]) => {
      const node = frames.get(id)
      if (node === undefined) return []
      const { functionName, url, lineNumber } = node.callFrame
      const location = url.startsWith('file://') ? url.slice('file://'.length).replace(`${input.root}/`, '') : url === '' ? '(native)' : url
      return [
        {
          frame: `${location}:${String(lineNumber + 1)} ${functionName === '' ? '(anonymous)' : functionName}`,
          owner: ownerOf(url, input.root, functionName),
          selfMillis: millis(micros),
          micros,
        },
      ]
    })
    .sort((left, right) => right.micros - left.micros || (left.frame < right.frame ? -1 : 1))
    .slice(0, Math.max(input.top, 0))
    .map(({ frame, owner, selfMillis }) => ({ frame, owner, selfMillis }))
  return { totalMillis, idleMillis, owners, frames: ranked }
}
