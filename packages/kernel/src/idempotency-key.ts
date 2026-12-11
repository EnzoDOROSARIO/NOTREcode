import { Schema } from 'effect'

/**
 * The input field an operation adds to opt in (`OperationDef.idempotencyKey`): one id per intent, made by the caller
 * (a confirm button, a form) and kept across its retries.
 */
const IdempotencyKey = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128))

/** The optional input field itself, described once for every operation that opts in. */
export const idempotencyKeyField = Schema.optionalKey(
  IdempotencyKey.annotate({ description: 'One id per confirmed intent, kept across retries: a repeat returns the first result.' }),
)
