import { Effect } from 'effect'
import type { CheckContext, Platform, Requirement } from './check.ts'
import { Commands } from './command.ts'

/**
 * Why a check cannot run here, one line per missing requirement. Empty means it would run. Environment variables are
 * named, never read out: a report may be shared, a key may not.
 */
export const missingOf = (options: { readonly requires: Requirement; readonly context: CheckContext }) =>
  Effect.gen(function* () {
    const reasons: Array<string> = []
    const requires = options.requires
    for (const name of requires.env ?? []) {
      const value = options.context.env[name]
      if (value === undefined || value === '') reasons.push(`${name} is not set`)
    }
    for (const name of requires.binaries ?? []) {
      const found = yield* Commands.findBinary({ name, repoRoot: options.context.repoRoot, env: options.context.env })
      if (found === undefined) reasons.push(`${name} is not on PATH`)
    }

    const platforms: ReadonlyArray<Platform> | undefined = requires.platforms
    if (platforms !== undefined && !platforms.includes(options.context.platform))
      reasons.push(`runs on ${platforms.join(' or ')} only (this is ${options.context.platform})`)
    if (reasons.length > 0 && requires.note !== undefined) reasons.push(requires.note)
    return reasons
  })
