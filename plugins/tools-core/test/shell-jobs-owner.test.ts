import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Effect } from 'effect'
import { shellKill, shellOutput, shellRun } from '../src/contracts.ts'
import { agentIn, alice, workspace } from './harness.ts'

/**
 * A background job belongs to the thread whose agent started it. Its output is a build or a deploy log, and its process
 * is that thread's server, so another thread's agent can neither read what it printed nor stop it. A person reaches
 * every job — the owner's CLI and the web UI are how a person manages a job a thread left behind — and a job started
 * outside any thread belongs to nobody in particular, as it always has.
 */
describe('a background job and the thread that started it', () => {
  it.live(
    'an agent in another thread reads and kills nothing, and the refusal is the one an unknown id gives',
    () =>
      Effect.gen(function* () {
        const { kernel, root } = yield* workspace()
        const started = yield* kernel.invoke(shellRun, { command: '/bin/sleep 30', background: true }).pipe(withInvocation(agentIn('t1', root)))
        if (started._tag !== 'Started') return assert.fail('a background job answers with its id')

        // The answer an id that never existed gives, to compare against: a job's existence never crosses threads.
        const unknown = yield* Effect.flip(kernel.invoke(shellOutput, { jobId: 'job-nobody' }).pipe(withInvocation(agentIn('t2'))))
        const read = yield* Effect.flip(kernel.invoke(shellOutput, { jobId: started.jobId }).pipe(withInvocation(agentIn('t2'))))
        assert.strictEqual(read._tag, 'JobNotFound')
        assert.strictEqual(read.hint, unknown.hint, 'a job held by another thread is not found, exactly as a missing one')
        const killed = yield* Effect.flip(kernel.invoke(shellKill, { jobId: started.jobId }).pipe(withInvocation(agentIn('t2'))))
        assert.strictEqual(killed._tag, 'JobNotFound')
        assert.strictEqual(killed.hint, unknown.hint)

        // Both refusals left the job alone: the thread that started it still reads a running job.
        const running = yield* kernel.invoke(shellOutput, { jobId: started.jobId }).pipe(withInvocation(agentIn('t1')))
        assert.strictEqual(running.status, 'running')

        // A person reaches every job, from the CLI or the web.
        const stopped = yield* kernel.invoke(shellKill, { jobId: started.jobId }).pipe(withInvocation(alice))
        assert.strictEqual(stopped.status, 'killed')
      }),
    20_000,
  )

  it.live('a job started outside any thread stays readable and killable from every thread', () =>
    Effect.gen(function* () {
      const { kernel } = yield* workspace()
      const started = yield* kernel.invoke(shellRun, { command: '/bin/sleep 30', background: true }).pipe(withInvocation(alice))
      if (started._tag !== 'Started') return assert.fail('a background job answers with its id')

      const reading = yield* kernel.invoke(shellOutput, { jobId: started.jobId }).pipe(withInvocation(agentIn('t2')))
      assert.strictEqual(reading.status, 'running')
      const stopped = yield* kernel.invoke(shellKill, { jobId: started.jobId }).pipe(withInvocation(agentIn('t2')))
      assert.strictEqual(stopped.status, 'killed')
    }),
  )
})
