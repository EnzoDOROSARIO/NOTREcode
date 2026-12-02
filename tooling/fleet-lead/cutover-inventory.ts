import { Schema } from 'effect'

const Id = Schema.String.check(Schema.isMinLength(1))
const Commit = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/u))
const Input = Schema.Struct({
  pending: Schema.Array(Id),
  attempts: Schema.Array(Schema.Struct({ orderKey: Id, state: Schema.Literals(['live', 'unknown', 'finished']) })),
  legacy: Schema.Array(Schema.Struct({ orderKey: Id, branch: Id, tip: Commit, landedCommit: Schema.optionalKey(Commit) })),
  observations: Schema.Array(
    Schema.Struct({
      branch: Id,
      tip: Schema.optionalKey(Commit),
      verdict: Schema.Literals(['published', 'not-pushed', 'unknown']),
      publishedCommit: Schema.optionalKey(Commit),
      onMain: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  native: Schema.Array(Schema.Struct({ orderKey: Id, threadId: Id, runId: Id, entryId: Schema.optionalKey(Id) })),
})

export const inventory = (json: string) => {
  const data = Schema.decodeUnknownSync(Schema.fromJsonString(Input))(json)
  const unique = (values: ReadonlyArray<string>, label: string) => {
    if (new Set(values).size !== values.length) throw new Error(`Duplicate ${label}`)
  }
  unique(data.pending, 'pending order')
  unique(
    data.attempts.map(row => row.orderKey),
    'attempt',
  )
  unique(
    data.legacy.map(row => row.orderKey),
    'legacy order',
  )
  unique(
    data.legacy.map(row => row.branch),
    'legacy branch',
  )
  unique(
    data.observations.map(row => row.branch),
    'observation',
  )
  unique(
    data.native.map(row => row.orderKey),
    'native order',
  )
  unique(
    data.native.map(row => row.threadId),
    'native thread',
  )
  unique(
    data.native.map(row => row.runId),
    'native run',
  )
  const keys = new Set([
    ...data.pending,
    ...data.attempts.map(row => row.orderKey),
    ...data.legacy.map(row => row.orderKey),
    ...data.native.map(row => row.orderKey),
  ])
  return Array.from(keys, orderKey => {
    const pending = data.pending.includes(orderKey)
    const attempt = data.attempts.find(row => row.orderKey === orderKey)
    const legacy = data.legacy.find(row => row.orderKey === orderKey)
    const native = data.native.find(row => row.orderKey === orderKey)
    const observation = data.observations.find(row => row.branch === legacy?.branch)
    const result = (status: 'hold' | 'published' | 'legacy-only' | 'native-only', reason: string) => ({ orderKey, status, reason })
    if (native && (pending || attempt || legacy)) return result('hold', 'Both native and legacy claim this order')
    if (attempt && attempt.state !== 'finished') return result('hold', 'Legacy attempt is live or its state is unknown')
    if (legacy) {
      if (pending) return result('hold', 'Pending order also has a frozen branch')
      if (!observation || !observation.tip) return result('hold', 'Remote branch observation is missing')
      if (observation.tip !== legacy.tip) return result('hold', 'Remote branch moved since the frozen inventory')
      if (legacy.landedCommit && observation.verdict === 'published' && observation.onMain === true && observation.publishedCommit === legacy.landedCommit)
        return result('published', 'Mapped landed commit independently verified on origin/main')
      return result('hold', 'Publication is unverified or verdicts do not agree')
    }
    if (attempt) return result('hold', 'Finished attempt has no frozen branch and verdict')
    if (pending) return result('legacy-only', 'Pending legacy order')
    return result('native-only', 'Native order')
  })
}
