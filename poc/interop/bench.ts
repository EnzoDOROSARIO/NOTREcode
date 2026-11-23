import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect } from 'effect'
import { measureOverhead } from './src/overhead.bench.ts'

const calls = Number(process.argv[2] ?? 5000)
console.log(JSON.stringify(await Effect.runPromise(measureOverhead({ calls }).pipe(Effect.provide(NodeServices.layer)))))
