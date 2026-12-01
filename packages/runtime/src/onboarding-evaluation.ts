import { Schema } from 'effect'
import type { OnboardingStep } from './manifest.ts'

const isRecord = Schema.is(Schema.Record(Schema.String, Schema.Json))
const isArray = Schema.is(Schema.Array(Schema.Json))

/** The value at a dotted path (`trust.status`, `threads.0`); a missing segment is `null`. */
const valueAt = (value: Schema.Json, path: string | undefined): Schema.Json => {
  if (path === undefined || path === '') return value
  let current: Schema.Json = value
  for (const segment of path.split('.')) {
    if (isArray(current)) current = current[Number(segment)] ?? null
    else if (isRecord(current)) current = current[segment] ?? null
    else return null
  }
  return current
}

/** Present: not null, false, 0, "", [] or {}. */
const isPresent = (value: Schema.Json) =>
  !(
    value === null ||
    value === false ||
    value === 0 ||
    value === '' ||
    (isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0)
  )

const sameJson = (left: Schema.Json, right: Schema.Json) => JSON.stringify(left) === JSON.stringify(right)

const isDone = (step: OnboardingStep, output: Schema.Json) => {
  const value = valueAt(output, step.check.path)
  return step.check.anyOf === undefined ? isPresent(value) : step.check.anyOf.some(expected => sameJson(expected, value))
}

/** How a step's check decides it is done: the value at its dotted path, judged present or equal to one of `anyOf`. */
export class OnboardingEvaluation {
  static readonly valueAt = valueAt
  static readonly isDone = isDone
}
