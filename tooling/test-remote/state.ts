/* oxlint-disable antislop/no-export-bag -- the baseline partial-result seam: main and the tests share the parser, formatter and resume rules. */
import type { Shard } from './shards.ts'

/**
 * The baseline's partial result: every red test id the finished shards reported, and the shards that still have no
 * summary. It is what the next tick resumes from: only `missing` shards run, against the same total and sha.
 */
export interface BaselineState {
  readonly total: number
  readonly missing: ReadonlyArray<number>
  readonly reds: ReadonlyArray<string>
}

export const formatBaselineState = (state: BaselineState): string =>
  [`total ${String(state.total)}`, `missing ${state.missing.join(' ')}`.trimEnd(), ...[...state.reds].sort().map(red => `red ${red}`)].join('\n') + '\n'

export const parseBaselineState = (text: string): BaselineState | undefined => {
  let total: number | undefined
  let missing: Array<number> | undefined
  const reds: Array<string> = []
  for (const line of text.split('\n')) {
    if (line.startsWith('total ')) {
      const value = Number(line.slice('total '.length).trim())
      if (!Number.isInteger(value) || value < 1) return undefined
      total = value
    } else if (line === 'missing' || line.startsWith('missing ')) {
      const found = line.slice('missing'.length).trim().split(/\s+/u).filter(Boolean).map(Number)
      if (found.some(index => !Number.isInteger(index))) return undefined
      missing = found
    } else if (line.startsWith('red ')) reds.push(line.slice('red '.length))
  }
  if (total === undefined || missing === undefined) return undefined
  if (missing.some(index => index < 1 || index > total)) return undefined
  return { total, missing: [...new Set(missing)].sort((left, right) => left - right), reds: [...new Set(reds)].sort() }
}

export const pendingShards = (state: BaselineState): ReadonlyArray<Shard> => state.missing.map(index => ({ index, total: state.total }))

/**
 * The next partial result after one run: finished shards leave `missing` and add their reds; a shard that failed twice
 * stays missing for the next tick. Reds already recorded are kept.
 */
export const advanceBaselineState = (input: {
  readonly prior?: BaselineState | undefined
  readonly total: number
  readonly finished: ReadonlyArray<{ readonly shard: Shard; readonly reds: ReadonlyArray<string> }>
  readonly missing: ReadonlyArray<{ readonly shard: Shard; readonly message: string }>
}): BaselineState => {
  const finished = new Set(input.finished.map(entry => entry.shard.index))
  const base = input.prior === undefined ? Array.from({ length: input.total }, (_, index) => index + 1) : input.prior.missing
  const remaining = new Set(base.filter(index => !finished.has(index)))
  for (const entry of input.missing) remaining.add(entry.shard.index)
  const reds = [...(input.prior?.reds ?? []), ...input.finished.flatMap(entry => entry.reds)]
  return {
    total: input.total,
    missing: [...remaining].sort((left, right) => left - right),
    reds: [...new Set(reds)].sort(),
  }
}
