import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentInterrupt, agentRun } from '@notrecode/agent-loop'
import type { ApprovalGrant } from '@notrecode/kernel/approval'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { CardApprovals } from '@notrecode/mcp/card-approvals'
import { runsApprove, runsGet, runsReject, runsWatch } from '@notrecode/runs'
import { approvalsPlugin } from '@notrecode/tools-core'
import { Deferred, Effect, Fiber, FileSystem, Path, Schedule, type Scope, Stream } from 'effect'
import { scratch, session, threadWith } from './harness.ts'

/**
 * A NOTREcode call a Codex turn made over MCP that needs a person, from the parked call to the card and back. The test
 * plays the MCP server (`CardApprovals.approve`, whose own side is `plugins/mcp/test/card-approvals.test.ts`); the fake
 * app-server passes the call's form on, as Codex does.
 */
const call = { operationId: 'notes.add', input: { text: 'from codex' }, shown: { text: 'from codex' }, reason: 'presets need a person' }

const byAnAgent = withInvocation({ participant: { id: 'agent:codex', kind: 'agent' }, scope: {}, correlationId: 'by-an-agent' })

interface Parked {
  readonly runId: string
  readonly threadId: string
  /** The grant the call got, once the program answered or the turn ended. */
  readonly grant: Effect.Effect<ApprovalGrant | undefined>
  /** What the program was told, as it wrote it down. */
  readonly answer: Effect.Effect<unknown, unknown>
}

const stateOf = Effect.fn('state of')(function* (runId: string, state: string) {
  const kernel = yield* Kernel
  yield* kernel.stream(runsWatch, { runId }).pipe(
    Stream.filter(entry => entry.event._tag === 'Lifecycle' && entry.event.state === state),
    Stream.take(1),
    Stream.runDrain,
  )
})

/** One Codex turn whose call waits on the run's card, handed to `use`; the turn ends afterwards. */
const parkedTurn = (use: (parked: Parked) => Effect.Effect<void, unknown, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const fixture = yield* path.fromFileUrl(new URL('./fixtures/codex-app-server/fake-app-server.mjs', import.meta.url))
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-parked-call-' })
    const answerFile = path.join(directory, 'answer')
    const answered = Stream.concat(Stream.make(undefined), fs.watch(directory)).pipe(
      Stream.mapEffect(() => fs.exists(answerFile)),
      Stream.filter(exists => exists),
      Stream.take(1),
      Stream.runDrain,
      Effect.orDie,
    )
    const args = [fixture, `--fake-parked-call=${directory}`]
    yield* session(
      {
        ...dirs,
        mode: 'protocols',
        plugins: [approvalsPlugin({ defaultMode: 'ask' })],
        providers: [{ definition: { id: 'codex', description: 'Codex.', protocol: 'codex', binary: process.execPath, args }, protocols: [] }],
      },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const threadId = yield* threadWith('make a preset')
        const told = yield* Deferred.make<void>()
        const ask = (id: string) =>
          Effect.andThen(Effect.orDie(fs.writeFileString(path.join(directory, 'call'), id)), Effect.andThen(Deferred.succeed(told, undefined), answered))
        const { runId } = yield* kernel.invoke(agentRun, { threadId, agent: 'codex' })
        // A call finds its turn only once the turn listens, which no event says.
        const approved = yield* Effect.forkChild(
          CardApprovals.approve({ threadId, call: Effect.succeed(call), ask }).pipe(
            Effect.repeat({ while: grant => grant === undefined && !Deferred.isDoneUnsafe(told), schedule: Schedule.spaced('10 millis') }),
          ),
        )
        yield* stateOf(runId, 'waitingApproval')
        yield* use({
          runId,
          threadId,
          grant: Fiber.join(approved),
          answer: Effect.map(fs.readFileString(answerFile), text => JSON.parse(text)),
        })
        yield* fs.writeFileString(path.join(directory, 'end'), '')
      }),
    )
  })

/** Each case boots a runtime and one fake CLI process. */
const live = (name: string, test: Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(test).pipe(Effect.provide(NodeServices.layer)), 20_000)

describe('a call a Codex turn made over MCP that needs a person', () => {
  live(
    'is shown on the run\u2019s card, and a person\u2019s yes covers that call with that input',
    parkedTurn(({ runId, grant, answer }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const { pendingApproval } = yield* kernel.invoke(runsGet, { runId })
        assert.deepInclude(pendingApproval?.request ?? {}, { tool: 'notes.add', agent: 'codex', once: true })
        // The run keeps no arguments: the card's sentence is where the person reads them.
        assert.strictEqual(pendingApproval?.reason, 'codex wants to run notes.add — {"text":"from codex"} · presets need a person')

        yield* kernel.invoke(runsApprove, { runId, approval: pendingApproval?.key ?? '' })
        const granted = yield* grant
        assert.strictEqual(granted?.operationId, 'notes.add')
        assert.strictEqual(granted?.input, '{"text":"from codex"}')
        // SAFETY: the fake app-server records the elicitation's JSON answer, which is always an object.
        assert.deepInclude((yield* answer) as object, { action: 'accept' })
      }),
    ),
  )

  live(
    'stays waiting when an agent answers it, and is refused when the person rejects it',
    parkedTurn(({ runId, grant, answer }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const refused = yield* kernel.invoke(runsApprove, { runId }).pipe(byAnAgent, Effect.flip)
        assert.strictEqual(refused._tag, 'OperationDenied')
        assert.strictEqual((yield* kernel.invoke(runsGet, { runId })).state, 'waitingApproval')

        yield* kernel.invoke(runsReject, { runId })
        assert.isUndefined(yield* grant)
        // SAFETY: the fake app-server records the elicitation's JSON answer, which is always an object.
        assert.deepInclude((yield* answer) as object, { action: 'decline' })
      }),
    ),
  )

  live(
    'gets no approval once its turn is stopped',
    parkedTurn(({ runId, threadId, grant }) =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        yield* kernel.invoke(agentInterrupt, { runId })
        assert.isUndefined(yield* grant)
        yield* stateOf(runId, 'cancelled')
        // The run is over a moment before its program is: a call made in between ends with the turn, without a grant.
        assert.isUndefined(yield* CardApprovals.approve({ threadId, call: Effect.succeed(call), ask: () => Effect.never }))
      }),
    ),
  )
})
