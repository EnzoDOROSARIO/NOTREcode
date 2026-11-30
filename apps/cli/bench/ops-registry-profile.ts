/** The attribution half of `apps/cli/bench/ops-registry-profile.ts`: one delta per sample, and one bucket per frame. */

/** One frame of a V8 CPU profile sample: `url` is `''` for a V8 pseudo-frame or a Node builtin with no script. */
export interface CallFrame {
  readonly functionName: string
  readonly url: string
  readonly lineNumber: number
}

interface ProfileNode {
  readonly id: number
  readonly callFrame: CallFrame
}

/**
 * The part of a `.cpuprofile` this bench reads. `samples[i]` names the node the sampler caught at that instant and
 * `timeDeltas[i]` is how long that instant lasted, in microseconds, so the two arrays are one list of observations.
 */
export interface CpuProfile {
  readonly nodes: ReadonlyArray<ProfileNode>
  readonly samples: ReadonlyArray<number>
  readonly timeDeltas: ReadonlyArray<number>
}

/** What one sample's frame is evidence of. `unassigned` is the sampler catching nothing of ours. */
export type Bucket = 'registry' | 'module-load' | 'runtime' | 'other' | 'unassigned'

interface Share {
  readonly samples: number
  readonly micros: number
}

interface NodeShare extends Share {
  readonly id: number
  readonly functionName: string
  readonly url: string
  readonly bucket: Bucket
}

export interface Attribution {
  /** Samples the profile holds: one per observation, repeated across a node that stayed on top. */
  readonly samples: number
  /** Nodes the profile declares. Idle and collector frames are nodes too, so this is never a work count. */
  readonly nodes: number
  /** Declared nodes that own at least one sample: the unique side of the same observations. */
  readonly nodesWithSamples: number
  readonly totalMicros: number
  readonly shares: Readonly<Record<Bucket, Share>>
  /** Declared nodes that owned a sample, most microseconds first. */
  readonly hottest: ReadonlyArray<NodeShare>
}

/** V8's own frames: the sampler caught no JavaScript of ours, or the collector. */
const v8Frames = new Set(['(root)', '(idle)', '(program)', '(garbage collector)', '(wait)'])

/**
 * Frames that load code instead of running the command: V8 compiling a module, Node resolving, reading or linking one.
 * A source run compiles every `.ts` module it imports here; a bundle pays this once per chunk.
 */
const moduleLoadFrames = new Set([
  'compileSourceTextModule',
  'compileFunction',
  'compileForInternalLoader',
  'compileCache',
  'wrapModuleLoad',
  'link',
  'internalModuleStat',
  'readPackageJSON',
  'deserializePackageJSON',
  'getPackageScopeConfig',
  'getPackageScopeForPath',
  'resolveSync',
])
const moduleLoadUrl = /^node:internal\/(?:modules|bootstrap\/realm)\b/u

/**
 * The contract table itself: `apps/cli/src/registry.ts` and the kernel that arranges its plugins in a source run, and the
 * chunks a production bundle names after them. Everything else a bundle loads is a dependency, not the registry.
 */
const registryUrl = /\/apps\/cli\/src\/registry\b|\/packages\/kernel\/src\//u
const registryChunk = /\/chunks\/(?:contracts|kernel|registry)-/u

/**
 * One frame's bucket. A bundle minifies function names, so a bundle's only signal is the chunk name a frame lives in;
 * an empty `url` with a named function is a Node builtin frame (a syscall wrapper), which is runtime work, not silence.
 */
export const classify = (frame: CallFrame): Bucket => {
  if (v8Frames.has(frame.functionName)) return 'unassigned'
  if (moduleLoadFrames.has(frame.functionName) || moduleLoadUrl.test(frame.url)) return 'module-load'
  if (registryUrl.test(frame.url) || registryChunk.test(frame.url)) return 'registry'
  if (frame.url === '' || frame.url.startsWith('node:') || frame.url.startsWith('wasm:')) return 'runtime'
  return 'other'
}

const emptyShare = (): Share => ({ samples: 0, micros: 0 })

/**
 * Attributes every sample to its frame's bucket and to the node that owned it.
 *
 * The loop walks **samples**, not nodes: a node the sampler caught three times owns three deltas, and `samples` is the
 * observation count, not the size of the profile. A sample whose id the profile does not declare is unassigned: it belongs
 * to nothing this bench can name.
 */
export const attributeProfile = (profile: CpuProfile): Attribution => {
  const declared = new Map(profile.nodes.map(node => [node.id, node]))
  const shares: Record<Bucket, Share> = {
    registry: emptyShare(),
    'module-load': emptyShare(),
    runtime: emptyShare(),
    other: emptyShare(),
    unassigned: emptyShare(),
  }
  const perNode = new Map<number, Share>()
  let totalMicros = 0
  for (const [index, id] of profile.samples.entries()) {
    const micros = profile.timeDeltas[index] ?? 0
    totalMicros += micros
    const node = declared.get(id)
    const bucket = node === undefined ? 'unassigned' : classify(node.callFrame)
    const share = shares[bucket]
    shares[bucket] = { samples: share.samples + 1, micros: share.micros + micros }
    if (node === undefined) continue
    const owned = perNode.get(id) ?? emptyShare()
    perNode.set(id, { samples: owned.samples + 1, micros: owned.micros + micros })
  }
  const hottest: Array<NodeShare> = []
  for (const [id, owned] of perNode) {
    const node = declared.get(id)
    if (node === undefined) continue
    hottest.push({
      id,
      functionName: node.callFrame.functionName,
      url: node.callFrame.url,
      bucket: classify(node.callFrame),
      samples: owned.samples,
      micros: owned.micros,
    })
  }
  return {
    samples: profile.samples.length,
    nodes: profile.nodes.length,
    nodesWithSamples: perNode.size,
    totalMicros,
    shares,
    hottest: hottest.sort((left, right) => right.micros - left.micros || left.id - right.id),
  }
}
