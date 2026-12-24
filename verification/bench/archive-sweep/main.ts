/** Prints how long archiving `runs` finished runs holds up everything else, over three rounds. */
import { Effect } from 'effect'
import { measure } from './measure.ts'

const runs = Number(process.argv[2] ?? 50)

Effect.runPromise(measure({ runs, events: 400, rounds: 3 })).then(result => console.log(JSON.stringify(result)))
