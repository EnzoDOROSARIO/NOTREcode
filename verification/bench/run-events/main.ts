/** Prints what a tool call costs along a turn of `calls` calls (four journal events each). */
import { Effect } from 'effect'
import { measure } from './measure.ts'

const calls = Number(process.argv[2] ?? 1000)

Effect.runPromise(measure({ calls })).then(result => console.log(JSON.stringify(result)))
