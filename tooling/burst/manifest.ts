import { PathClaims } from '../../packages/task-graph/src/claims.ts'
import { Schema } from 'effect'

/**
 * A burst is many small independent slices, each run by a cheap executor that writes one commit and proves it with a
 * precheck receipt, then one strong integrator that rebases, fixes and queues the whole stack. This module is the
 * manifest's own rules: the input a lead writes once, the refusals that stop a bad one before any executor starts, and
 * the waves the fan-out runs in. The template that dispatches them is
 * [`.agents/skills/plan-and-delegate/burst/workflow.js`](../../.agents/skills/plan-and-delegate/burst/workflow.js).
 *
 * The overlap rule is [`PathClaims`](../../packages/task-graph/src/claims.ts), the same one an executor order and a
 * swarm task obey: a file two executors write is a conflict the integrator resolves by hand, so it is refused here.
 */

/** One slice: a unit of work one executor can do alone, with the files it may write and the command that proves it. */
export const BurstSlice = Schema.Struct({
  /** The slug the receipt, the tally and the run name it by: lowercase letters, digits and `-`. */
  id: Schema.String,
  title: Schema.String,
  /** The exact POSIX files it may write, relative to the repository root (no glob, no directory, no overlap). */
  touchset: Schema.Array(Schema.String),
  /** What says it is done, in words a person can check against its commit. */
  acceptance: Schema.String,
  /** The one command the executor runs before its single commit; it writes the receipt the child returns. */
  precheck: Schema.String,
})
export type BurstSlice = typeof BurstSlice.Type

/** The manifest a lead writes and the workflow template consumes: versioned, with the tree it was planned against. */
export const SliceManifest = Schema.Struct({
  version: Schema.Literal(1),
  id: Schema.String,
  title: Schema.String,
  /** The `main@origin` commit the slices were planned on: a burst holds while this is not the trunk any more. */
  expectedBase: Schema.NullOr(Schema.String),
  slices: Schema.Array(BurstSlice),
})
export type SliceManifest = typeof SliceManifest.Type

/** What is wrong with a manifest and the edit that fixes it, in the shape the other planners use. */
export interface BurstRefusal {
  readonly message: string
  readonly hint: string
}

/** A planned manifest: no refusal, and the waves it runs in when there is none. */
export interface BurstWavePlan {
  readonly refusal: BurstRefusal | null
  readonly waves: ReadonlyArray<ReadonlyArray<BurstSlice>>
}

/** The session's live-child cap: a workflow's children count against it, and 12 is what DSH allows. */
const maxLiveChildren = 12

const refused = (message: string, hint: string): BurstRefusal => ({ message, hint })

/** The one wording a claim refusal uses for a slice: `PathClaims.describe` with the burst's nouns. */
const sliceNouns = { one: 'slice', many: 'slices' } as const

/** The files a manifest's slices own, as the claim rule reads them: a slice's `id` is its claimant key. */
const claimsOf = (manifest: SliceManifest) => manifest.slices.map(slice => ({ key: slice.id, own: slice.touchset }))

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const commitId = /^[0-9a-f]{12,40}$/u

/** The manifest's own refusals, its wave plan, and the hold a moved base puts on it. No file is read. */
export class BurstPlanner {
  /** Why a manifest cannot run, or null: cap, non-empty slices, slug ids, exact disjoint touchsets, and its base. */
  static readonly refusalOf = (
    input: SliceManifest | { readonly manifest: SliceManifest; readonly liveChildCap?: number | undefined },
    liveChildCap = maxLiveChildren,
  ): BurstRefusal | null => {
    const manifest = 'slices' in input ? input : input.manifest
    const cap = ('slices' in input ? liveChildCap : input.liveChildCap) ?? maxLiveChildren
    if (!Number.isInteger(cap) || cap < 1) {
      return refused(
        `the live-child cap is ${String(cap)}; a burst needs at least 1`,
        'Pass a cap of at least 1: `--live-child-cap 8` runs eight slices at once, the rest in later waves.',
      )
    }
    if (cap > maxLiveChildren) {
      return refused(
        `the live-child cap is ${String(cap)}; one session runs at most ${String(maxLiveChildren)} live children`,
        `Pass a cap of ${String(maxLiveChildren)} or lower, or split the manifest into two bursts: a running workflow's children count against the session cap.`,
      )
    }
    if (manifest.slices.length === 0) {
      return refused('the manifest holds no slice', 'Name at least one slice: a burst with no slice spends a workflow start and integrates nothing.')
    }
    for (const slice of manifest.slices) {
      if (!slug.test(slice.id)) {
        return refused(
          `slice ${JSON.stringify(slice.id)} is not a slug`,
          'Use lowercase letters, digits and `-` for a slice id (`docs-sweep`): the receipt file, the tally row and the run name use it.',
        )
      }
      if (slice.precheck.trim() === '') {
        return refused(
          `slice ${slice.id} names no precheck`,
          'Give every slice the one command that proves it before its commit (`node --run burst:precheck`): a slice with no receipt is one the integrator has to check by hand.',
        )
      }
    }
    const claims = PathClaims.refusalOf(claimsOf(manifest))
    if (claims !== null) {
      const description = PathClaims.describe(claims, sliceNouns)
      return refused(description.message, description.hint)
    }
    if (manifest.expectedBase !== null && !commitId.test(manifest.expectedBase)) {
      return refused(
        `expectedBase ${JSON.stringify(manifest.expectedBase)} is not a commit id`,
        'Put the full `main@origin` commit id the slices were planned on, or `null` to plan without a base hold.',
      )
    }
    return null
  }

  /**
   * The hold a moved base puts on a burst: a repo-wide change (a rename, a respell) rewrites every line the slices
   * touch, so integrating them while it is in flight resolves conflicts the rename would have avoided. A burst waits.
   */
  static readonly baseRefusalOf = (input: { readonly expectedBase: string | null; readonly actualBase: string }): BurstRefusal | null => {
    if (input.expectedBase === null || input.expectedBase === input.actualBase) return null
    return refused(
      `the base moved from ${input.expectedBase} to ${input.actualBase} since the burst was planned`,
      'Hold the burst: a repo-wide change (a rename, a respell, a generated-file regeneration) is in flight, and its landing rewrites the lines these slices touch. Replan the slices on the new trunk once it lands, then start.',
    )
  }

  /** The slices in waves that fit the live-child cap, in manifest order: no wave starts before the previous one reported. */
  static readonly wavesOf = (input: {
    readonly slices: ReadonlyArray<BurstSlice>
    readonly liveChildCap?: number | undefined
  }): ReadonlyArray<ReadonlyArray<BurstSlice>> => {
    const cap = input.liveChildCap ?? maxLiveChildren
    const waves: Array<ReadonlyArray<BurstSlice>> = []
    for (let start = 0; start < input.slices.length; start += cap) waves.push(input.slices.slice(start, start + cap))
    return waves
  }

  /** The refusal and the waves together, so a caller never plans a manifest its own rules would refuse. */
  static readonly planOf = (input: { readonly manifest: SliceManifest; readonly liveChildCap?: number | undefined }): BurstWavePlan => {
    const refusal = BurstPlanner.refusalOf(input)
    if (refusal !== null) return { refusal, waves: [] }
    return { refusal: null, waves: BurstPlanner.wavesOf({ slices: input.manifest.slices, liveChildCap: input.liveChildCap }) }
  }
}
