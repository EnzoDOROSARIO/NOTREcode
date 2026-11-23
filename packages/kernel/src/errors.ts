import { Schema } from 'effect'

export class OperationDenied extends Schema.TaggedError<OperationDenied>()('OperationDenied', {
  operationId: Schema.String,
  reason: Schema.String,
  by: Schema.String,
}) {}

export class ApprovalRequired extends Schema.TaggedError<ApprovalRequired>()('ApprovalRequired', {
  operationId: Schema.String,
  reason: Schema.String,
  by: Schema.String,
}) {}

export const resolutionErrorKinds = [
  'UnknownOperation',
  'MissingImpl',
  'ImplConflict',
  'Cycle',
  'DanglingConstraint',
  'ForceBelowOrg',
  'DuplicateOperation',
] as const

export class ResolutionError extends Schema.TaggedError<ResolutionError>()('ResolutionError', {
  operationId: Schema.String,
  kind: Schema.Literals(resolutionErrorKinds),
  involved: Schema.Array(Schema.String),
  message: Schema.String,
}) {}

export class InvalidInput extends Schema.TaggedError<InvalidInput>()('InvalidInput', {
  operationId: Schema.String,
  by: Schema.String,
  message: Schema.String,
}) {}

export class GenerationRejected extends Schema.TaggedError<GenerationRejected>()('GenerationRejected', {
  errors: Schema.Array(ResolutionError),
}) {}

export type InvokeError = OperationDenied | ApprovalRequired | ResolutionError | InvalidInput
