#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema } from 'effect'
import { labelOf, quarantineEntries } from './entries.ts'
import { ageInDays, maxAgeDays, problems, type QuarantineProblem } from './rules.ts'

/**
 * A flaky test is quarantined, never deleted and never silently rerun: `quarantine.json` names the test, its owner, the
 * day and the plan row that tracks the fix. The unit suite runs this check, so an entry without an owner or older than
 * the budget fails the gate that would otherwise hide it.
 */

class QuarantineStale extends Schema.TaggedError<QuarantineStale>()('QuarantineStale', { message: Schema.String, hint: Schema.String }) {}

/**
 * The committed list as this tool reads it: every field problem, plus each file that is not in the tree. It reads the
 * real clock on purpose — a quarantine expires on a calendar day, not against a test's fixed timestamp — which is why
 * the unit suite calls this instead of comparing dates itself.
 */
export const committedProblems = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const found: Array<QuarantineProblem> = [...problems({ entries: quarantineEntries, now: new Date() })]
    for (const entry of quarantineEntries) {
      if (!(yield* fs.exists(path.join(root, entry.file)))) found.push({ entry: labelOf(entry), problem: 'names a file that does not exist' })
    }

    return found
  })

const program = Effect.gen(function* () {
  const path = yield* Path.Path
  const root = path.resolve(import.meta.dirname, '..', '..')
  const now = new Date()
  for (const entry of quarantineEntries) {
    const age = ageInDays({ since: entry.since, now })
    yield* Console.log(`${labelOf(entry)}: owner ${entry.owner}, ${age === undefined ? 'undated' : `${age} days`}, ${entry.issue}`)
  }
  const found = yield* committedProblems(root)
  if (found.length === 0) return yield* Console.log(`quarantine: ${quarantineEntries.length} entries, each owned and younger than ${maxAgeDays} days`)
  for (const problem of found) yield* Console.error(`${problem.entry}: ${problem.problem}`)
  return yield* new QuarantineStale({
    message: `${found.length} quarantine entr${found.length === 1 ? 'y needs' : 'ies need'} a fix`,
    hint: 'Fix the test and delete its entry, or renew the entry with a fresh date, an owner and the plan row that tracks it. `node --run test:quarantine` runs the list either way.',
  })
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
