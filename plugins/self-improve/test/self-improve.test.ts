import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { definePlugin, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { modelsPlugin, scriptedModels } from '@maocode/models'
import { awaitApproval, runKind, runsPlugin, runsReject, runsRetry, runsStart } from '@maocode/runs'
import { threadsPlugin } from '@maocode/threads'
import { messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { Effect, Fiber, FileSystem, Layer, Path, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { improveApply, improveDismiss, improveProposals, improveRecord, improveReview, improveSignals, operations } from '../src/contracts.ts'
import { makeSelfImprovePlugin, selfImprovePlugin } from '../src/index.ts'
import { Friction } from '../src/signals.ts'
import { database, demoClaim, demoFlaky, demoLookup, demoPlugin, inThread } from './harness.ts'

const failIn = (kernel: KernelShape, thread: string) => Effect.ignore(kernel.invoke(demoFlaky, { fail: true }).pipe(withInvocation(inThread(thread))))

const failKey = 'failure:demo.flaky:DemoFailure'

describe('collectors', () => {
  it.effect('records failed calls per operation and error tag, never successes or its own operations', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([demoPlugin, selfImprovePlugin])
      yield* kernel.invoke(demoFlaky, { fail: false })
      yield* Effect.forEach(['t1', 't2', 't3'], thread => failIn(kernel, thread), { discard: true })
      const result = yield* kernel.invoke(improveSignals, {})
      assert.strictEqual(result.events, 3)
      assert.deepStrictEqual(
        result.signals.map(signal => [signal.key, signal.kind, signal.operationId, signal.hits, signal.threads, signal.recurring]),
        [[failKey, 'failure', 'demo.flaky', 3, 3, true]],
      )
      const sample = result.signals[0]?.samples[0] ?? ''
      assert.include(sample, 'DemoFailure: disk <path> is full')
      assert.include(sample, 'hint: free space and retry')
    }).pipe(Effect.provide(database)),
  )

  // Dogfooding F16: `workspaces.get WorkspaceNotFound` (a probe) topped the signals, sampled as the tag three times.
  it.effect('leaves queries alone by default (probes, and the direct path), and describes a message-less error by its fields', () =>
    Effect.gen(function* () {
      const probe = (kernel: KernelShape) =>
        Effect.forEach(['t1', 't2', 't3'], thread => Effect.ignore(kernel.invoke(demoLookup, { thread }).pipe(withInvocation(inThread(thread)))), {
          discard: true,
        })
      const quiet = yield* makeKernel([demoPlugin, selfImprovePlugin])
      yield* probe(quiet)
      yield* Effect.ignore(quiet.invoke(demoClaim, { thread: 'abc' }).pipe(withInvocation(inThread('abc'))))
      const recorded = yield* quiet.invoke(improveSignals, {})
      assert.deepStrictEqual(
        recorded.signals.map(signal => [signal.key, signal.samples]),
        [['failure:demo.claim:DemoNotFound', ['DemoNotFound: thread=abc — thread=abc']]],
      )

      assert.isTrue((yield* quiet.explain(demoLookup)).direct, 'an unwrapped query keeps the kernel fast path')

      const counting = yield* makeKernel([demoPlugin, makeSelfImprovePlugin({ collectors: { queries: true } })])
      yield* probe(counting)
      assert.include(
        (yield* counting.invoke(improveSignals, {})).signals.map(signal => signal.key),
        'failure:demo.lookup:DemoNotFound',
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('records calls slower than slowMs, measured on the kernel clock', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([demoPlugin, makeSelfImprovePlugin({ slowMs: 1_000 })])
      const fast = yield* Effect.forkChild(kernel.invoke(demoFlaky, { fail: false, waitMs: 10 }))
      yield* TestClock.adjust(10)
      yield* Fiber.join(fast)
      const slow = yield* Effect.forkChild(kernel.invoke(demoFlaky, { fail: false, waitMs: 2_000 }))
      yield* TestClock.adjust(2_000)
      yield* Fiber.join(slow)
      const result = yield* kernel.invoke(improveSignals, { kind: 'slow' })
      assert.deepStrictEqual(
        result.signals.map(signal => [signal.key, signal.hits, signal.samples]),
        [['slow:demo.flaky', 1, ['demo.flaky took 2000 ms']]],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('records a human correction only right after an agent message', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([threadsPlugin, selfImprovePlugin])
      const thread = yield* kernel.invoke(threadsCreate, { title: 'fix the build' })
      const say = (kind: 'human' | 'agent', text: string) =>
        kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] }).pipe(withInvocation(inThread(thread.id, kind)))
      yield* say('human', 'no, start with the tests')
      yield* say('agent', 'Done: I rewrote the parser.')
      yield* say('human', 'No, that is not what I asked. Revert it.')
      yield* say('human', 'no really, revert it')
      const result = yield* kernel.invoke(improveSignals, { kind: 'correction' })
      assert.deepStrictEqual(result.signals.map(signal => [signal.key, signal.hits]).sort(), [
        ['correction:messages.send:misunderstood-requirement', 1],
        ['correction:messages.send:unwanted-change', 1],
      ])
    }).pipe(Effect.provide(database)),
  )

  it.effect('records rejected approvals and retried runs by run kind', () =>
    Effect.gen(function* () {
      const gated = definePlugin({
        id: 'gated',
        version: '1.0.0',
        setup: Effect.succeed(
          runKind({
            kind: 'fixture.deploy',
            description: 'Waits for a human approval, then completes.',
            input: Schema.Struct({}),
            output: Schema.Struct({}),
            run: input => Effect.as(awaitApproval('deploy to production'), input),
          }),
        ),
      })
      const kernel = yield* makeKernel([threadsPlugin, runsPlugin(), gated, selfImprovePlugin])
      const run = yield* kernel.invoke(runsStart, { kind: 'fixture.deploy', input: {} })
      assert.strictEqual(run.state, 'waitingApproval')
      yield* kernel.invoke(runsReject, { runId: run.runId, reason: 'wrong environment' })
      yield* kernel.invoke(runsRetry, { runId: run.runId })
      const result = yield* kernel.invoke(improveSignals, {})
      assert.deepStrictEqual(result.signals.map(signal => [signal.key, signal.hits, signal.samples]).sort(), [
        ['approval-rejected:runs.reject:fixture.deploy', 1, ['wrong environment']],
        ['run-retried:runs.retry:fixture.deploy', 1, ['fixture.deploy is waitingApproval after runs.retry']],
      ])
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps at most maxEvents events, dropping the oldest', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([makeSelfImprovePlugin({ maxEvents: 10 })])
      yield* Effect.forEach(
        Array.from({ length: 15 }, (_, index) => index),
        index =>
          Effect.andThen(TestClock.adjust(1), kernel.invoke(improveRecord, { kind: 'reported', key: `reported:${index}`, excerpt: `friction ${index}` })),
        { discard: true },
      )
      const result = yield* kernel.invoke(improveSignals, { limit: 200 })
      assert.strictEqual(result.events, 10)
      assert.isFalse(result.signals.some(signal => signal.key === 'reported:0'))
      assert.isTrue(result.signals.some(signal => signal.key === 'reported:14'))
    }).pipe(Effect.provide(database)),
  )

  it.effect('redacts credential shapes and clips excerpts', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([selfImprovePlugin])
      const event = yield* kernel.invoke(improveRecord, {
        kind: 'reported',
        key: 'reported:auth',
        excerpt: `the call sent Bearer abcdefghijklmnopqrstuvwxyz and api_key=sk-live-1234567890abcdef ${'x'.repeat(400)}`,
      })
      assert.notInclude(event.excerpt, 'abcdefghijklmnop')
      assert.notInclude(event.excerpt, '1234567890abcdef')
      assert.isAtMost(event.excerpt.length, 240)
    }).pipe(Effect.provide(database)),
  )
})

describe('review', () => {
  // Dogfooding F16: at 3 threads or 10 hits, one person's session never proposed anything.
  it.effect('proposes once the same failure comes back three times in one thread (defaults: 2 threads or 3 hits)', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([demoPlugin, selfImprovePlugin])
      yield* Effect.forEach([1, 2, 3], () => failIn(kernel, 'solo'), { discard: true })
      const reviewed = yield* kernel.invoke(improveReview, {})
      assert.deepStrictEqual(
        reviewed.proposals.map(item => [item.key, item.hits, item.threads]),
        [[failKey, 3, 1]],
      )
    }).pipe(Effect.provide(database)),
  )

  it.effect('turns recurring signals into one rule proposal per key, re-proposing a dismissed key only on new evidence', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([demoPlugin, selfImprovePlugin, modelsPlugin({ usage: false }), scriptedModels({ turns: [] })])
      yield* failIn(kernel, 'once')
      const quiet = yield* kernel.invoke(improveReview, {})
      assert.deepStrictEqual(quiet.proposals, [], 'one failure in one thread is an incident, not a recurring signal')
      assert.deepStrictEqual(quiet.warnings, [
        'no signal is recurring yet: 1 key(s) were seen in fewer than 2 threads and fewer than 3 times. `improve.signals` lists them; plugins.builtin.self-improve.config.recurring lowers the bar.',
      ])

      yield* Effect.forEach(['t1', 't2'], thread => failIn(kernel, thread), { discard: true })
      const first = yield* kernel.invoke(improveReview, {})
      assert.strictEqual(first.model, null, 'the model review is off by default: an exhausted script would have failed')
      assert.deepStrictEqual(first.warnings, [])
      const [proposal] = first.proposals
      assert.deepStrictEqual(
        first.proposals.map(item => [item.key, item.target, item.source, item.status, item.hits, item.threads, item.patch]),
        [[failKey, 'test', 'rules', 'open', 3, 3, null]],
      )
      assert.include(proposal?.title ?? '', 'demo.flaky')

      yield* failIn(kernel, 't4')
      const second = yield* kernel.invoke(improveReview, {})
      assert.deepStrictEqual(
        second.proposals.map(item => [item.id, item.hits]),
        [[proposal?.id, 4]],
        'an open proposal is refreshed, not duplicated',
      )

      yield* TestClock.adjust(1)
      const dismissed = yield* kernel.invoke(improveDismiss, { id: proposal?.id ?? '', reason: 'the disk was full on a CI runner' })
      assert.strictEqual(dismissed.status, 'dismissed')
      yield* TestClock.adjust(1)
      yield* failIn(kernel, 't5')
      assert.deepStrictEqual((yield* kernel.invoke(improveReview, {})).proposals, [], 'no new evidence, no new attempt')

      yield* Effect.forEach(
        Array.from({ length: 10 }, (_, index) => `n${index}`),
        thread => failIn(kernel, thread),
        { discard: true },
      )
      const reopened = yield* kernel.invoke(improveReview, {})
      assert.strictEqual(reopened.proposals.length, 1)
      assert.notStrictEqual(reopened.proposals[0]?.id, proposal?.id)

      const all = yield* kernel.invoke(improveProposals, { status: 'all' })
      assert.deepStrictEqual(all.proposals.map(item => item.status).sort(), ['dismissed', 'open'])
    }).pipe(Effect.provide(database)),
  )

  it.effect('lets an opt-in model refine proposals, keeping only known keys and guidance-only patches', () =>
    Effect.gen(function* () {
      const patch = ['*** Begin Patch', '*** Update File: AGENTS.md', '@@', ' # Rules', '+1. Check free disk space before a long build.', '*** End Patch'].join(
        '\n',
      )
      const answer = JSON.stringify({
        proposals: [
          { key: failKey, target: 'agents-md', title: 'Check disk space first', rationale: 'Every sample is a full disk.', patch },
          { key: 'failure:made.up:Nope', target: 'test', title: 'Invented', rationale: 'Not a real key.', patch: null },
        ],
      })
      const kernel = yield* makeKernel([
        demoPlugin,
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ text: ['Here you go:\n```json\n', answer, '\n```'] }] }),
      ])
      yield* Effect.forEach(['t1', 't2', 't3'], thread => failIn(kernel, thread), { discard: true })
      const reviewed = yield* kernel.invoke(improveReview, {})
      assert.strictEqual(reviewed.model, 'scripted/default')
      assert.deepStrictEqual(
        reviewed.proposals.map(item => [item.key, item.target, item.title, item.source, item.patch]),
        [[failKey, 'agents-md', 'Check disk space first', 'model', patch]],
      )
      assert.strictEqual(reviewed.warnings.length, 1)
      assert.include(reviewed.warnings[0] ?? '', 'unknown key')
    }).pipe(Effect.provide(database)),
  )

  it.effect('keeps rule proposals and warns when the model fails', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        demoPlugin,
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ fail: 'auth' }] }),
      ])
      yield* Effect.forEach(['t1', 't2', 't3'], thread => failIn(kernel, thread), { discard: true })
      const reviewed = yield* kernel.invoke(improveReview, {})
      assert.strictEqual(reviewed.model, null)
      assert.deepStrictEqual(
        reviewed.proposals.map(item => item.source),
        ['rules'],
      )
      assert.include(reviewed.warnings[0] ?? '', 'review.enabled')
    }).pipe(Effect.provide(database)),
  )
})

describe('apply', () => {
  it.effect('writes a proposal patch through fs.applyPatch only with confirm, once', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = yield* fs.makeTempDirectoryScoped({ prefix: 'self-improve-ws-' })
      yield* fs.writeFileString(path.join(root, 'AGENTS.md'), '# Rules\n')
      const patch = ['*** Begin Patch', '*** Update File: AGENTS.md', '@@', ' # Rules', '+1. Check free disk space before a long build.', '*** End Patch'].join(
        '\n',
      )
      const answer = JSON.stringify({ proposals: [{ key: failKey, target: 'agents-md', title: 'Check disk space first', rationale: 'Full disks.', patch }] })
      const services = yield* Layer.build(Layer.merge(Workspace.layer(root), ShellJobs.layer))
      const kernel = yield* makeKernel([
        demoPlugin,
        toolsCorePlugin(),
        makeSelfImprovePlugin({ review: { enabled: true, model: 'scripted/default' } }),
        modelsPlugin({ usage: false }),
        scriptedModels({ turns: [{ text: [answer] }] }),
      ]).pipe(Effect.provide(services))
      yield* Effect.forEach(['t1', 't2', 't3'], thread => failIn(kernel, thread), { discard: true })
      const [proposal] = (yield* kernel.invoke(improveReview, {})).proposals

      const unconfirmed = yield* Effect.flip(kernel.invokeEncoded(improveApply.id, { id: proposal?.id }))
      assert.strictEqual(unconfirmed._tag, 'InvalidInput', 'confirm has no default')
      assert.strictEqual(yield* fs.readFileString(path.join(root, 'AGENTS.md')), '# Rules\n')

      const applied = yield* kernel.invoke(improveApply, { id: proposal?.id ?? '', confirm: true })
      assert.strictEqual(applied.status, 'applied')
      assert.include(applied.resolution ?? '', 'jj restore AGENTS.md')
      assert.strictEqual(yield* fs.readFileString(path.join(root, 'AGENTS.md')), '# Rules\n1. Check free disk space before a long build.\n')

      const again = yield* Effect.flip(kernel.invoke(improveApply, { id: proposal?.id ?? '', confirm: true }))
      assert.strictEqual(again._tag, 'ProposalNotOpen')
    }).pipe(Effect.provide(database), Effect.provide(NodeServices.layer)),
  )

  it.effect('marks a proposal without a patch accepted, and names unknown ids', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([demoPlugin, selfImprovePlugin])
      yield* Effect.forEach(['t1', 't2', 't3'], thread => failIn(kernel, thread), { discard: true })
      const [proposal] = (yield* kernel.invoke(improveReview, {})).proposals
      const accepted = yield* kernel.invoke(improveApply, { id: proposal?.id ?? '', confirm: true })
      assert.strictEqual(accepted.status, 'accepted')
      const missing = yield* Effect.flip(kernel.invoke(improveDismiss, { id: 'nope', reason: 'x' }))
      assert.strictEqual(missing._tag, 'ProposalNotFound')
      assert.include(missing._tag === 'ProposalNotFound' ? missing.hint : '', 'improve.proposals')
    }).pipe(Effect.provide(database)),
  )
})

describe('contracts and pure rules', () => {
  it('every operation input has a JSON Schema an agent tool can offer', () => {
    for (const operation of operations) {
      const document = Schema.toJsonSchemaDocument(operation.input)
      assert.isTrue(Schema.is(Schema.Record(Schema.String, Schema.Json))(document.schema), operation.id)
      assert.isAbove(operation.description?.length ?? 0, 20, operation.id)
      if (operation.kind === 'mutation') assert.include(operation.description ?? '', 'Runs only when', operation.id)
    }
  })

  it('scores only pushback at the start of a message', () => {
    assert.deepStrictEqual(Friction.correctionThemesOf('Investigate again and confirm everything'), [])
    assert.deepStrictEqual(Friction.correctionThemesOf('still broken after your change'), ['incomplete-or-unfixed'])
    assert.deepStrictEqual(Friction.correctionThemesOf(`${'context '.repeat(80)} revert it`), [])
  })

  it('accepts only guidance paths in model patches and parses fenced JSON once', () => {
    assert.isTrue(Friction.patchTouchesOnlyGuidance('*** Begin Patch\n*** Add File: .agents/skills/x/SKILL.md\n+hi\n*** End Patch'))
    assert.isFalse(Friction.patchTouchesOnlyGuidance('*** Begin Patch\n*** Update File: packages/kernel/src/kernel.ts\n*** End Patch'))
    assert.isFalse(Friction.patchTouchesOnlyGuidance('*** Begin Patch\n*** Add File: docs/../src/x.ts\n*** End Patch'))
    assert.isUndefined(Friction.parseModelAnswer('no json here'))
    assert.deepStrictEqual(Friction.parseModelAnswer('```json\n{"proposals":[]}\n```'), [])
    assert.strictEqual(Friction.excerptOf('a\n\n  b'), 'a b')
  })
})
