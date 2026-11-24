import { Schema } from 'effect'

/**
 * The recovery path: what to change or do next. Optional on the wire so peers built before it still decode; every
 * kernel construction site fills it.
 */
const hint = Schema.optional(Schema.String)

export class OperationDenied extends Schema.TaggedError<OperationDenied>()('OperationDenied', {
  operationId: Schema.String,
  reason: Schema.String,
  by: Schema.String,
  hint,
}) {}

export class ApprovalRequired extends Schema.TaggedError<ApprovalRequired>()('ApprovalRequired', {
  operationId: Schema.String,
  reason: Schema.String,
  by: Schema.String,
  hint,
}) {}

export const resolutionErrorKinds = [
  'UnknownOperation',
  'MissingImpl',
  'ImplConflict',
  'Cycle',
  'DanglingConstraint',
  'ForceBelowOrg',
  'DuplicateOperation',
  'SetupFailed',
] as const

export class ResolutionError extends Schema.TaggedError<ResolutionError>()('ResolutionError', {
  operationId: Schema.String,
  kind: Schema.Literals(resolutionErrorKinds),
  involved: Schema.Array(Schema.String),
  message: Schema.String,
  hint,
}) {}

type ResolutionErrorKind = (typeof resolutionErrorKinds)[number]

const resolutionHint = (operationId: string, kind: ResolutionErrorKind, involved: ReadonlyArray<string>): string => {
  const named = involved.join(', ') || 'none'
  switch (kind) {
    case 'UnknownOperation':
      return `Enable the plugin that defines ${operationId} (plugins.list, plugins.enable), or check the id against tools.list.`
    case 'MissingImpl':
      return `No implementation of ${operationId} applies to this caller: enable a plugin that implements it, or check the scope and match of its impl contributions with operations.explain.`
    case 'ImplConflict':
      return `Add \`overrides\` to one of ${named}, or give them different scopes or strengths.`
    case 'Cycle':
      return `Remove one before/after constraint among ${named}, or move one contribution to another band.`
    case 'DanglingConstraint':
      return `Drop the before/after entries that name unknown contributions (${named}), or load the plugin that provides them.`
    case 'ForceBelowOrg':
      return `Give ${named} strength normal, or move it to installation or org scope: force is reserved for those.`
    case 'DuplicateOperation':
      return `Define ${operationId} in one plugin only: remove it from ${named}, or disable the duplicate plugin.`
    case 'SetupFailed':
      return `Fix the setup of ${named} (the generation diagnostics say why), or reload without strict to commit the generation without it.`
  }
}

/** A `ResolutionError` with the recovery path its kind implies. */
export const resolutionError = (fields: {
  readonly operationId: string
  readonly kind: ResolutionErrorKind
  readonly involved: ReadonlyArray<string>
  readonly message: string
}): ResolutionError => new ResolutionError({ ...fields, hint: resolutionHint(fields.operationId, fields.kind, fields.involved) })

export class InvalidInput extends Schema.TaggedError<InvalidInput>()('InvalidInput', {
  operationId: Schema.String,
  by: Schema.String,
  message: Schema.String,
  hint,
}) {}

/** A pinned run asked for behavior this kernel no longer has. Resuming on other behavior is the caller's choice: re-pin. */
export class PlanDrift extends Schema.TaggedError<PlanDrift>()('PlanDrift', {
  expected: Schema.String,
  actual: Schema.String,
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
  hint,
}) {}

/** An operation's own typed failure, encoded with its error Schema, as it crosses a process or language boundary. */
export class OperationFailed extends Schema.TaggedError<OperationFailed>()('OperationFailed', {
  operationId: Schema.String,
  error: Schema.Unknown,
  hint,
}) {}

export class GenerationRejected extends Schema.TaggedError<GenerationRejected>()('GenerationRejected', {
  errors: Schema.Array(ResolutionError),
  hint,
}) {}

export const errorHints = {
  denied: (operationId: string, by: string) =>
    `${by} refused this call: run operations.explain on ${operationId} to see the guard, then change its configuration or ask a person to allow the call.`,
  approval: (operationId: string) =>
    `A person must approve this exact call of ${operationId}: approve the parked run (runs.approve) or retry with an approval grant, or relax the guard (approvals.setMode).`,
  boundaryInput: (operationId: string) => `Pass input matching the ${operationId} input Schema; tools.list shows its JSON Schema.`,
  preparedInput: (by: string) => `${by} rewrote the input into one the Schema rejects: fix or disable that prepare contribution (operations.explain lists it).`,
  drift: (removed: ReadonlyArray<string>) =>
    removed.length > 0
      ? `Reinstall ${removed.join(', ')} (plugins.revert restores a recorded version), or re-pin the run on the current plugins.`
      : 'The pinned plugin versions changed: revert them (plugins.revert), or re-pin the run on the current plugins.',
  failed: (operationId: string) => `Read the encoded \`error\` for the cause; the error Schema of ${operationId} is listed by tools.list.`,
  rejected: 'Fix each listed resolution error (each carries its own hint); the previous generation stays live until then.',
}

export type InvokeError = OperationDenied | ApprovalRequired | ResolutionError | InvalidInput | PlanDrift

/** Every error an encoded call can return. Transports encode and decode it with this one Schema. */
export const WireError = Schema.Union([OperationDenied, ApprovalRequired, ResolutionError, InvalidInput, PlanDrift, OperationFailed])
export type WireError = typeof WireError.Type
