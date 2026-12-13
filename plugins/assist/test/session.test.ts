import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { agent, human } from '@notrecode/kernel-test/invocation'
import { fsRead, fsWrite } from '@notrecode/tools-core/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { Duration, Effect, FileSystem, Fiber, Layer, Option, Path, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { type AssistEvent, type AssistPrompt, type AssistScope, assistPlugin, makeAssistSession } from '../src/index.ts'

/**
 * The host's guard, driven the way `notre get-help` drives it: a session object, a real tools-core kernel over a temporary
 * workspace, and calls made as the paired device's `did:key`. No relay is involved, so a failure here is the guard's,
 * not a socket's.
 */
const setup = (options: { readonly scope?: AssistScope; readonly trustSession?: boolean; readonly approvalTimeout?: Duration.Duration } = {}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'assist-workspace-' })
    yield* fs.writeFileString(path.join(root, 'hello.txt'), 'hello world\n')
    const auditPath = path.join(root, 'notre-get-help.log')
    const session = yield* makeAssistSession({
      scope: options.scope ?? 'shell',
      trustSession: options.trustSession ?? false,
      auditPath,
      approvalTimeout: options.approvalTimeout,
    })
    const device = { id: 'dev_1', did: 'did:key:z6MkHelperDeviceKey', name: 'helper laptop', code: 'K7QM-2XFD' }
    const services = yield* Layer.build(Layer.merge(Workspace.layer(root), ShellJobs.layer))
    const kernel = yield* makeKernel([toolsCorePlugin(), assistPlugin({ session })]).pipe(Effect.provide(services))

    const asDevice = human(device.did, { correlationId: 'helper-call' })
    const asAgent = agent('agent-local', { correlationId: 'local-call' })
    return { fs, path, root, auditPath, session, device, kernel, asDevice, asAgent }
  }).pipe(Effect.provide(NodeServices.layer))

/** Every event queued so far; the session's queue is unbounded, so this never waits. */
const drain = (session: { readonly events: Queue.Queue<AssistEvent> }) => Effect.map(Queue.takeAll(session.events), chunk => [...chunk])

/** Waits on the next prompt the guard offered, never on a timer. */
const promptOf = (session: { readonly events: Queue.Queue<AssistEvent> }): Effect.Effect<AssistPrompt> =>
  Stream.fromQueue(session.events).pipe(
    Stream.filter((event): event is Extract<AssistEvent, { readonly _tag: 'Prompt' }> => event._tag === 'Prompt'),
    Stream.map(event => event.prompt),
    Stream.runHead,
    Effect.map(Option.getOrThrow),
  )

describe('the host guard over a help session', () => {
  it.effect('runs nothing from a device whose match code the host has not compared, and says which code to compare', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice, auditPath, fs } = yield* setup()
      yield* session.awaitConsent(device)
      const denied = yield* Effect.flip(kernel.invoke(fsRead, { path: 'hello.txt' }).pipe(withInvocation(asDevice)))
      assert.strictEqual(denied._tag, 'OperationDenied')
      assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'K7QM-2XFD')
      assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'press y')
      // The refusal is in the audit log too: the host sees a call that was stopped, not silence.
      const audit = yield* fs.readFileString(auditPath)
      assert.include(audit, '"verdict":"denied"')
      assert.include(audit, 'match code not compared yet')
    }),
  )

  it.effect('lets a read run without asking, logs it, and keeps the answer to the host a log line', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice, auditPath, fs } = yield* setup({ scope: 'read' })
      yield* session.open(device)
      const read = yield* kernel.invoke(fsRead, { path: 'hello.txt' }).pipe(withInvocation(asDevice))
      assert.include(read.content, 'hello world')
      const events = yield* drain(session)
      assert.isFalse(
        events.some(event => event._tag === 'Prompt'),
        'a read never asks the host',
      )
      const logged = events.flatMap(event => (event._tag === 'Call' ? [event.entry] : []))
      // `fs.read` resolves the workspace root first, and that query is a call from the same device: both are logged.
      assert.deepStrictEqual(logged.map(entry => [entry.operation, entry.verdict]).sort(), [
        ['fs.read', 'read'],
        ['workspace.root', 'read'],
      ])
      assert.include(yield* fs.readFileString(auditPath), '"operation":"fs.read","verdict":"read"')
    }),
  )

  it.effect('parks a write until the host answers no, then refuses it with nothing written', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice, root, fs, path } = yield* setup()
      yield* session.open(device)
      const call = yield* Effect.forkChild(kernel.invoke(fsWrite, { path: 'written.txt', content: 'x' }).pipe(withInvocation(asDevice)))
      const prompt = yield* promptOf(session)
      assert.strictEqual(prompt.operation, 'fs.write')
      assert.include(prompt.summary, 'path=written.txt')
      assert.isFalse(yield* fs.exists(path.join(root, 'written.txt')), 'nothing ran before the answer')
      assert.isTrue(yield* session.decide(prompt, 'no'))
      const denied = yield* Effect.flip(Fiber.join(call))
      assert.strictEqual(denied._tag, 'OperationDenied')
      assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'the host refused fs.write')
      assert.isFalse(yield* fs.exists(path.join(root, 'written.txt')))
    }),
  )

  it.effect('runs the parked write once the host answers yes, and logs the approval', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice, root, fs, path, auditPath } = yield* setup()
      yield* session.open(device)
      const call = yield* Effect.forkChild(kernel.invoke(fsWrite, { path: 'written.txt', content: 'x' }).pipe(withInvocation(asDevice)))
      const prompt = yield* promptOf(session)
      yield* session.decide(prompt, 'yes')
      assert.isTrue((yield* Fiber.join(call)).created)
      assert.strictEqual(yield* fs.readFileString(path.join(root, 'written.txt')), 'x')
      assert.include(yield* fs.readFileString(auditPath), '"verdict":"approved"')
    }),
  )

  it.effect('"always this session" answers once and stops asking for the rest of the session', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice } = yield* setup()
      yield* session.open(device)
      const first = yield* Effect.forkChild(kernel.invoke(fsWrite, { path: 'a.txt', content: 'a' }).pipe(withInvocation(asDevice)))
      const prompt = yield* promptOf(session)
      yield* session.decide(prompt, 'always')
      yield* Fiber.join(first)
      assert.isTrue((yield* session.state).trustSession)
      yield* drain(session)
      const second = yield* kernel.invoke(fsWrite, { path: 'b.txt', content: 'b' }).pipe(withInvocation(asDevice))
      assert.isTrue(second.created)
      const events = yield* drain(session)
      assert.isFalse(events.some(event => event._tag === 'Prompt'))
      const verdicts = events.flatMap(event => (event._tag === 'Call' ? [event.entry.verdict] : []))
      assert.deepStrictEqual([...new Set(verdicts)].sort(), ['read', 'trusted'])
    }),
  )

  it.effect('--trust-session runs changes without asking and still logs them as trusted', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice } = yield* setup({ trustSession: true })
      yield* session.open(device)
      assert.isTrue((yield* kernel.invoke(fsWrite, { path: 't.txt', content: 't' }).pipe(withInvocation(asDevice))).created)
      const events = yield* drain(session)
      assert.isFalse(events.some(event => event._tag === 'Prompt'))
      assert.deepStrictEqual([...new Set(events.flatMap(event => (event._tag === 'Call' ? [event.entry.verdict] : [])))].sort(), ['read', 'trusted'])
    }),
  )

  it.effect('leaves every other caller alone: the local person and their agents are not asked or logged', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asAgent, auditPath, fs } = yield* setup()
      yield* session.open(device)
      yield* kernel.invoke(fsRead, { path: 'hello.txt' }).pipe(withInvocation(asAgent))
      const calls = (yield* drain(session)).flatMap(event => (event._tag === 'Call' ? [event.entry] : []))
      assert.deepStrictEqual(calls, [])
      assert.isFalse(yield* fs.exists(auditPath), 'a help session logs the helper, not the host')
    }),
  )

  it.effect('refuses every later call once the session ended, with the way to open a new one', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice } = yield* setup()
      yield* session.open(device)
      yield* session.end('stopped')
      const denied = yield* Effect.flip(kernel.invoke(fsRead, { path: 'hello.txt' }).pipe(withInvocation(asDevice)))
      assert.strictEqual(denied._tag, 'OperationDenied')
      assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'notre get-help')
      assert.include(denied._tag === 'OperationDenied' ? denied.reason : '', 'stopped')
    }),
  )

  it.effect('refuses a change nobody answered in time instead of leaving it parked', () =>
    Effect.gen(function* () {
      const { kernel, session, device, asDevice, root, fs, path } = yield* setup({ approvalTimeout: Duration.seconds(30) })
      yield* session.open(device)
      const call = yield* Effect.forkChild(kernel.invoke(fsWrite, { path: 'late.txt', content: 'late' }).pipe(withInvocation(asDevice)))
      yield* promptOf(session)
      yield* TestClock.adjust('31 seconds')
      const denied = yield* Effect.flip(Fiber.join(call))
      assert.strictEqual(denied._tag, 'OperationDenied')
      assert.isFalse(yield* fs.exists(path.join(root, 'late.txt')))
    }),
  )
})
