import { assert, describe, it } from '@effect/vitest'
import {
  Caller,
  type CallerShape,
  CliFailure,
  CliSettings,
  Confirm,
  type ConfirmOptions,
  failure,
  Output,
  type OutputShape,
  Server,
} from '@notrecode/cli-plugin'
import { WireError } from '@notrecode/kernel/errors'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Exit, Ref, Schema, Stream } from 'effect'
import { runsApproveCommand } from '../src/cli/runs.ts'
import { awaitApproval, runKind } from '../src/authoring.ts'
import { runsGet, runsStart } from '../src/index.ts'
import { platform, restart, scratch } from './fixtures.ts'

/**
 * Multiplayer M6 on the CLI: `notre runs approve` shows the call (tool, agent, directory) before it asks, and its approve
 * carries the digest of what it showed, like the web card's.
 */

const requestPlugin = definePlugin({
  id: 'fixture-cli-request',
  version: '1.0.0',
  setup: Effect.succeed([
    ...runKind({
      kind: 'fixture.cli-request',
      description: 'Parks on one approval bound to a tool call.',
      input: Schema.Struct({}),
      output: Schema.Struct({ by: Schema.String }),
      run: () =>
        awaitApproval('the agent wants to run a command', {
          key: 'call',
          request: { tool: 'shell.run', input: { command: 'make deploy' }, cwd: '/work/app', agent: 'builder' },
        }),
    }),
  ]),
})

const never = failure('nothing else is reachable here', 'None.')
const MessageOf = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String, hint: Schema.String }))
const rendered = (error: unknown): CliFailure => {
  const decoded = MessageOf(error)
  return decoded._tag === 'Some' ? failure(decoded.value.message, decoded.value.hint) : failure('the call failed', 'Retry.')
}

/** The CLI's caller over the kernel, recording every input it sends: what the command asked the server for. */
const recordingCaller = (kernel: KernelShape, sent: Ref.Ref<ReadonlyArray<{ readonly id: string; readonly input: unknown }>>): CallerShape => ({
  remote: false,
  invoke: (operation, input) =>
    Ref.update(sent, all => [...all, { id: operation.id, input }]).pipe(Effect.andThen(kernel.invoke(operation, input)), Effect.mapError(rendered)),
  invokeTyped: (operation, input) =>
    Ref.update(sent, all => [...all, { id: operation.id, input }]).pipe(
      Effect.andThen(kernel.invoke(operation, input)),
      Effect.mapError(error => (Schema.is(WireError)(error) ? rendered(error) : error)),
    ),
  invokeEncoded: () => Effect.fail(never),
  stream: () => Stream.fail(never),
  streamEncoded: () => Stream.fail(never),
})

const approveWith = (options: {
  readonly kernel: KernelShape
  readonly answer: (asked: ConfirmOptions) => Effect.Effect<boolean, CliFailure>
  readonly flags?: unknown
}) =>
  Effect.gen(function* () {
    const sent = yield* Ref.make<ReadonlyArray<{ readonly id: string; readonly input: unknown }>>([])
    const lines = yield* Ref.make<ReadonlyArray<string>>([])
    const push = (text: string) => Ref.update(lines, all => [...all, text])
    const out: OutputShape = { write: push, line: (text = '') => push(text), status: (text = '') => push(`! ${text}`), diagnostic: text => push(`! ${text}`) }
    const exit = yield* runsApproveCommand
      .run({ args: { id: 'bound' }, flags: options.flags ?? {}, usage: 'notre runs approve', prepared: undefined })
      .pipe(
        Effect.provideService(Caller, recordingCaller(options.kernel, sent)),
        Effect.provideService(Output, out),
        Effect.provideService(Confirm, options.answer),
        Effect.provideService(Server, { invoke: () => Effect.fail(never) }),
        Effect.provideService(CliSettings, { json: false, quiet: false, verbose: false, color: false }),
        Effect.scoped,
        Effect.exit,
      )

    return { exit, sent: yield* Ref.get(sent), text: (yield* Ref.get(lines)).join('\n') }
  })

describe('notre runs approve', () => {
  it.effect('shows the call, the agent and its directory before asking, and binds the approve to it', () =>
    Effect.gen(function* () {
      const { db } = yield* scratch
      yield* restart({
        db,
        plugins: [requestPlugin],
        use: session =>
          Effect.gen(function* () {
            yield* session.kernel.invoke(runsStart, { kind: 'fixture.cli-request', input: {}, runId: 'bound' })
            const digest = (yield* session.kernel.invoke(runsGet, { runId: 'bound' })).pendingApproval?.request?.digest
            assert.isString(digest)

            const unattended = yield* approveWith({
              kernel: session.kernel,
              answer: asked => Effect.fail(failure(asked.unattended.message, asked.unattended.hint)),
            })
            assert.isTrue(Exit.isFailure(unattended.exit), 'a pipe without --yes approves nothing')
            assert.strictEqual((yield* session.kernel.invoke(runsGet, { runId: 'bound' })).state, 'waitingApproval')

            const questions: Array<string> = []
            const answered = yield* approveWith({
              kernel: session.kernel,
              answer: asked => Effect.sync(() => questions.push(asked.question)).pipe(Effect.as(true)),
            })
            assert.isTrue(Exit.isSuccess(answered.exit), JSON.stringify(answered.exit))
            assert.include(answered.text, 'shell.run for builder in /work/app', 'the call is shown before the question')
            assert.include(questions.join('\n'), 'shell.run')
            assert.deepStrictEqual(
              answered.sent.find(call => call.id === 'runs.approve')?.input,
              { runId: 'bound', approval: 'approval:call', request: digest },
              'the approve carries the digest of what it showed',
            )
          }),
      })
    }).pipe(Effect.provide(platform)),
  )
})
