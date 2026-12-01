import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem } from 'effect'
import { circleWorkflow, circleWorkflowFile, sourceWorkflowFile } from '../generate.ts'

/**
 * The `sandbox` job is the one runner that has bubblewrap and unprivileged user namespaces, and it fails when a case
 * skipped. plans/17 LH1 and LH2 ride on it: the language-host's Linux network namespace proof and the Go example, whose
 * `skipIf` would otherwise need a binary that Ubuntu's `apt install golang-go` puts at `/usr/bin/go`. A copy of the job
 * that forgets either file, either package or `GO_BINARY` reads as proof while the cases skip, so the job's own text is
 * held here, from its key up to the next job so no other job's line can satisfy an assertion.
 */
const root = new URL('../../../', import.meta.url).pathname

describe('the sandbox job', () => {
  it.effect('runs the language-host Linux proofs with Go and Python installed and refuses a skipped case', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const source = yield* fs.readFileString(`${root}${sourceWorkflowFile}`)
      const start = source.indexOf('\n  sandbox:\n')
      const end = source.indexOf('\n  system:\n')
      assert.isAtLeast(start, 0, 'ci.yml has a sandbox job')
      assert.isAbove(end, start, 'ci.yml names the system job after it')
      const job = source.slice(start, end)
      for (const needed of [
        'packages/language-host/test/stdio-linux.system.test.ts',
        'packages/language-host/test/stdio.system.test.ts',
        'golang-go',
        'python3',
        'GO_BINARY: /usr/bin/go',
        'go version',
        'python3 --version',
        'unshare --user --map-root-user --net',
      ])
        assert.include(job, needed, `the sandbox job needs ${needed}`)
      // The gate is what makes the two files mean anything: a skipped Go or namespace case still exits 0.
      assert.include(job, '.numPendingTests', 'the gate reads the skipped count')
      assert.include(job, 'if [ "$skipped" -ne 0 ]')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('leaves the committed CircleCI copy equal to the workflow it derives from', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const source = yield* fs.readFileString(`${root}${sourceWorkflowFile}`)
      assert.strictEqual(yield* fs.readFileString(`${root}${circleWorkflowFile}`), circleWorkflow(source).text, 'run node --run regen -- --only ci-circleci')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
