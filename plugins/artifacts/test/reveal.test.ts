import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Effect, Exit } from 'effect'
import { artifactsPut, artifactsReveal } from '../src/contracts.ts'
import { Reveal } from '@notrecode/tools-core/reveal'
import { alice, artifactsKernel, scratch } from './harness.ts'

/**
 * Show in Finder from the image menu (owner round 12): it opens a window on the server's screen, so only the
 * installation's own user may ask, and only a store that keeps a file per artifact can answer. The success path opens a
 * real file manager, so it is proven by the command it builds, not by running it here.
 */

const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a failure')
  const error = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  return error?._tag === 'Fail' ? error.error : assert.fail('expected a typed failure')
}

const as = (participant: Invocation['participant']): Invocation => ({ participant, scope: {}, correlationId: `corr-${participant.id}` })

describe('artifacts.reveal', () => {
  it.live('refuses a remote caller before it looks the artifact up', () =>
    Effect.gen(function* () {
      const kernel = yield* artifactsKernel({ scratch: yield* scratch })
      const stored = yield* kernel.invoke(artifactsPut, { text: 'shown' }).pipe(withInvocation(alice))
      for (const caller of [as({ id: 'did:key:z6Mk-phone', kind: 'human' }), as({ id: 'agent:coder', kind: 'agent', onBehalfOf: alice.participant })]) {
        const refused = failureOf(yield* Effect.exit(kernel.invoke(artifactsReveal, { id: stored.id }).pipe(withInvocation(caller))))
        assert(refused._tag === 'ArtifactRevealRefused')
        assert.strictEqual(refused.reason, 'remote-caller')
        assert.include(refused.hint, 'Download')
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.live('refuses a store that keeps no file, and names the store that does', () =>
    Effect.gen(function* () {
      const kernel = yield* artifactsKernel({ scratch: yield* scratch, artifacts: { store: 'sqlite' } })
      const stored = yield* kernel.invoke(artifactsPut, { text: 'in a blob table' }).pipe(withInvocation(alice))
      const refused = failureOf(yield* Effect.exit(kernel.invoke(artifactsReveal, { id: stored.id }).pipe(withInvocation(alice))))
      assert(refused._tag === 'ArtifactRevealRefused')
      assert.strictEqual(refused.reason, 'no-local-file')
      assert.include(refused.hint, 'artifacts.store filesystem')
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it('selects the file in Finder and Explorer, and opens its folder on Linux', () => {
    const at = { file: '/home/me/.notrecode/artifacts/sha256/ab/abcd', folder: '/home/me/.notrecode/artifacts/sha256/ab' }
    assert.deepStrictEqual(Reveal.command({ platform: 'darwin', ...at }), { command: '/usr/bin/open', args: ['-R', at.file] })
    assert.deepStrictEqual(Reveal.command({ platform: 'win32', ...at }), { command: 'C:\\Windows\\explorer.exe', args: [`/select,${at.file}`] })
    assert.deepStrictEqual(Reveal.command({ platform: 'linux', ...at }), { command: '/usr/bin/xdg-open', args: [at.folder] })
  })
})
