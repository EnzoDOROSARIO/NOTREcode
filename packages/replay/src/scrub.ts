import { Schema } from 'effect'

/**
 * Privacy is an allowlist, not a regex: an operation records only the fields a projector names, and any value that is
 * not plain JSON is dropped and named. A plugin without a projector records nothing and marks the capture incomplete,
 * so "we could not capture this safely" is visible in the archive instead of being assumed (rule 4: never turn an
 * unexpected failure into success).
 */

export interface Projector {
  /** The operations this projector covers. A projector names the family it knows, never one call site. */
  readonly operations: ReadonlyArray<string>
  /** The top-level input fields that may be recorded verbatim. Everything else is replaced with a marker. */
  readonly fields: ReadonlyArray<string>
}

/** Stands in for a dropped field, so a reader sees a value was there without learning it. */
export const redactedMarker = '[redacted]'

/** Why a capture is incomplete, in terms safe to show: an operation name and a field path, never a value. */
export interface CaptureGap {
  readonly operation: string
  readonly field: string
  readonly reason: 'no-projector' | 'not-recordable'
}

type ProjectionOutcome =
  | { readonly kind: 'projected'; readonly value: Schema.Json; readonly dropped: ReadonlyArray<string> }
  | { readonly kind: 'gap'; readonly gap: CaptureGap }

/** A JSON object is created by `{}` or `JSON.parse`: anything else (a Date, a Map, a class instance) is not one. */
const isPlainObject = (value: unknown): value is object => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/** Rejects what a JSON encoding would flatten or stringify: a Date, an instance with methods, a cycle, a bigint. */
const isRecordable = (value: unknown, depth = 0): value is Schema.Json => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (depth > 32) return false
  if (Array.isArray(value)) return value.every(element => isRecordable(element, depth + 1))
  if (isPlainObject(value)) return Object.values(value).every(element => isRecordable(element, depth + 1))
  return false
}

export interface ReplayProjectors {
  readonly projectors: ReadonlyArray<Projector>
  /** The projector covering `operation`, if a plugin declared one. */
  readonly projectorFor: (operation: string) => Projector | undefined
  /** Projects a call's input, or reports the gap that makes its payload unrecordable. */
  readonly projectInput: (options: { readonly operation: string; readonly input: unknown }) => ProjectionOutcome
}

/**
 * Two projectors for one operation: a capture would record one payload two ways, so the registry refuses at build time.
 * A local invariant, thrown where a plugin's projectors are registered rather than travelling the Effect channel.
 */
class ReplayProjectorConflict extends Schema.TaggedError<ReplayProjectorConflict>()('ReplayProjectorConflict', {
  operation: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * The registry a capture starts from. Two projectors may not cover one operation (that is an ambiguity at capture
 * time, refused when the registry is built), and an input that is not a JSON object is a gap, never a redacted guess.
 */
const makeProjectors = (projectors: ReadonlyArray<Projector>): ReplayProjectors => {
  const byOperation = new Map<string, Projector>()
  for (const projector of projectors)
    for (const operation of projector.operations) {
      const existing = byOperation.get(operation)
      if (existing !== undefined)
        throw new ReplayProjectorConflict({
          operation,
          message: `two replay projectors cover ${operation}: one operation records its payloads one way`,
          hint: `Name ${operation} in one projector, and list every field that projector may record.`,
        })
      byOperation.set(operation, projector)
    }
  return {
    projectors: [...byOperation.values()],
    projectorFor: operation => byOperation.get(operation),
    projectInput: ({ operation, input }) => {
      const projector = byOperation.get(operation)
      if (projector === undefined) return { kind: 'gap', gap: { operation, field: 'input', reason: 'no-projector' } }
      if (!isRecordable(input)) return { kind: 'gap', gap: { operation, field: 'input', reason: 'not-recordable' } }
      const allowed = new Set(projector.fields)
      if (!isPlainObject(input)) {
        // A JSON scalar or array is recordable but has no named field: keep it whole only when the projector says so.
        return allowed.has('*')
          ? { kind: 'projected', value: input, dropped: [] }
          : { kind: 'gap', gap: { operation, field: 'input', reason: 'not-recordable' } }
      }
      const kept: Record<string, Schema.Json> = {}
      const dropped: Array<string> = []
      for (const [key, value] of Object.entries(input)) {
        if (!allowed.has(key)) dropped.push(key)
        // A named field holding a Date, a cycle or an instance would be flattened by JSON: that is a gap, not a value.
        else if (!isRecordable(value)) return { kind: 'gap', gap: { operation, field: key, reason: 'not-recordable' } }
        else kept[key] = value
      }
      for (const key of dropped) kept[key] = redactedMarker
      return { kind: 'projected', value: kept, dropped }
    },
  }
}

/** The manifest's view of the registry: which operations may be recorded and which of their fields. */
const declaredProjectorsOf = (registry: ReplayProjectors): ReadonlyArray<{ readonly operation: string; readonly fields: ReadonlyArray<string> }> =>
  registry.projectors.flatMap(projector => projector.operations.map(operation => ({ operation, fields: [...projector.fields] })))

/** Builds the projector registry a capture starts from, and the manifest view of the coverage it declares. */
export const Scrub = { projectors: makeProjectors, declared: declaredProjectorsOf }
