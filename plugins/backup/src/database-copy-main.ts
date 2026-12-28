import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Stdio } from 'effect'
import { Child } from './child-command.ts'
import { copyBytes } from './copy-bytes.ts'
import { endFailed } from './copy-child.ts'
import { holdRead } from './copy-hold.ts'
import { takeCopy } from './copy-take.ts'

/**
 * One checked copy of the live database, never made by the server itself: closing any raw handle on a database file drops
 * every SQLite lock its process holds. `take` is the process the backup starts; it starts `hold` and `copy` from this same
 * file, so the read is held by one process and the bytes are read by another.
 */
const program = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const [role, ...args] = Child.args({ args: yield* stdio.args, entry: Child.copy })
  if (role === 'take') return yield* takeCopy(args)
  if (role === 'hold') return yield* holdRead(args)
  if (role === 'copy') return yield* copyBytes(args)
  yield* endFailed({ reason: 'bad-option', detail: `there is no role "${role ?? ''}"`, hint: 'Use take, hold or copy.', left: [] })
})

export const runDatabaseCopy = () => NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))

if (globalThis.process?.argv[1]?.endsWith('database-copy-main.ts') === true) runDatabaseCopy()
