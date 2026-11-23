import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { Effect } from 'effect'
import { runWorker } from './worker.ts'

// Usage: MAOCODE_ENROLLMENT_TOKEN=… node worker-main.ts --url ws://host:port --id worker-1 [--home dir] [--slots 1]
const { values } = parseArgs({
  options: { url: { type: 'string' }, id: { type: 'string' }, home: { type: 'string' }, slots: { type: 'string', default: '1' } },
})
const token = process.env.MAOCODE_ENROLLMENT_TOKEN
if (values.url === undefined || values.id === undefined || token === undefined) {
  console.error('worker join needs --url, --id and the MAOCODE_ENROLLMENT_TOKEN environment variable (issue one with fleet.enroll)')
  process.exit(2)
}

const exit = await Effect.runPromiseExit(
  Effect.scoped(
    runWorker({
      url: values.url,
      token,
      workerId: values.id,
      homeDirectory: values.home ?? join(tmpdir(), `maocode-worker-${values.id}`),
      slots: Number(values.slots),
    }),
  ),
)
if (exit._tag === 'Failure') {
  console.error(String(exit.cause))
  process.exit(1)
}
