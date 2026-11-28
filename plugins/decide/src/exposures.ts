import type { Exposure } from '@maocode/mcp/contracts'
import { decideAsk } from './contracts.ts'

/**
 * `decide.ask` is a seam, not a command a person runs: a plan's `Judge` condition calls it, and a plugin replaces its
 * implementation. It is deliberately internal, so no agent gets a judge tool to call on its own behalf.
 */
export const decideExposures: ReadonlyArray<Exposure> = [
  {
    _tag: 'Internal',
    operation: decideAsk.id,
    reason: 'a seam a plan step’s Judge condition calls; a plugin replaces its implementation instead of calling it by hand',
  },
]
