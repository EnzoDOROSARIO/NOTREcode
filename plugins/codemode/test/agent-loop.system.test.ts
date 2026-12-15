import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import type { ModelRequest } from '@notrecode/models/contracts'
import { runsApprove } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Effect } from 'effect'
import { scratch, session } from './harness.ts'

/** Boots a runtime on SQLite files and spawns the sandbox twice (park, then resume). */
const turnTimeout = 20_000

const model = 'scripted/default'

const program = `
const [a, b] = await Promise.all([api.fs.read({ path: 'a.txt' }), api.fs.read({ path: 'b.txt' })])
const text = (file: { content: string }) => file.content.split('\\n').map(line => line.replace(/^\\d+: /, '')).join('\\n')
const summary = text(a) + '\\n' + text(b) + '\\n'
await api.fs.write({ path: 'summary.txt', content: summary })
return { lines: a.totalLines + b.totalLines }
`

describe('agent loop in codemode', () => {
  it.live(
    'one approval covers one program run: a second approval-needing call in the same program reports it is still not allowed',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const requests: Array<ModelRequest> = []
        // Two writes in one program: the first parks the run, the run is approved, then the program asks again for the second.
        const program = `
await api.fs.write({ path: 'one.txt', content: 'one\\n' })
await api.fs.write({ path: 'two.txt', content: 'two\\n' })
return 'done'
`
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            approvals: { defaultMode: 'ask' },
            agentLoop: { agents: [{ id: 'coder', model, tools: ['fs.write', 'codemode.run'] }] },
            codemode: { agents: { coder: 'codemode' } },
            turns: [
              request => {
                requests.push(request)
                return { toolCalls: [{ name: 'codemode_run', params: { code: program } }] }
              },
              request => {
                requests.push(request)
                return { text: ['Wrote one file.'] }
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'two writes' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write one.txt and two.txt' }] })
            const parked = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'coder', wait: true })
            assert.strictEqual(parked.state, 'waitingApproval', 'the first fs.write asks, so the program parks')

            const approved = yield* kernel.invoke(runsApprove, { runId: parked.runId })
            assert.strictEqual(approved.run.state, 'completed')
            assert.strictEqual(requests.length, 2, 'the model got the refusal as a tool result and answered')
            assert.include(JSON.stringify(requests[1]?.messages.at(-1)), 'still not allowed after approval')
            assert.strictEqual(yield* dirs.read('one.txt'), 'one\n', 'the approved call ran')
            const second = yield* Effect.exit(dirs.read('two.txt'))
            assert.strictEqual(second._tag, 'Failure', 'the second call was never granted')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    turnTimeout,
  )

  it.live(
    'a turn offers only codemode_run with the typed api, the program parks on approval, resumes, and the model gets its value',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* dirs.write('a.txt', 'alpha\n')
        yield* dirs.write('b.txt', 'beta\n')
        const requests: Array<ModelRequest> = []
        yield* session(
          {
            home: dirs.home,
            workspace: dirs.workspace,
            approvals: { defaultMode: 'ask' },
            agentLoop: { agents: [{ id: 'coder', model, tools: ['fs.read', 'fs.write', 'fs.glob', 'codemode.run'] }] },
            codemode: { agents: { coder: 'codemode' } },
            turns: [
              request => {
                requests.push(request)
                return { toolCalls: [{ name: 'codemode_run', params: { code: program } }] }
              },
              request => {
                requests.push(request)
                return { text: ['Summarized both files.'] }
              },
            ],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const thread = yield* kernel.invoke(threadsCreate, { title: 'summarize' })
            yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Write summary.txt from a.txt and b.txt' }] })
            const parked = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'coder', wait: true })
            assert.strictEqual(parked.state, 'waitingApproval', 'fs.write asks, so the whole program parks')

            const first = requests[0]
            assert.deepStrictEqual(
              first?.tools?.map(tool => tool.name),
              ['codemode_run'],
            )
            assert.include(first?.system ?? '', '# Code mode')
            assert.include(first?.system ?? '', 'readonly fs: Operations.fs.Api')
            assert.include(first?.system ?? '', 'read(input: ReadInput): Promise<ReadOutput>')
            assert.notInclude(first?.system ?? '', 'readonly shell:', 'only the agent’s allowed operations are in the api')
            assert.isFalse(yield* Effect.exit(dirs.read('summary.txt')).pipe(Effect.map(exit => exit._tag === 'Success')))

            const approved = yield* kernel.invoke(runsApprove, { runId: parked.runId })
            assert.strictEqual(approved.run.state, 'completed')
            assert.strictEqual(yield* dirs.read('summary.txt'), 'alpha\nbeta\n')
            const result = JSON.stringify(requests[1]?.messages.at(-1))
            assert.include(result, '"lines":2')
            assert.include(result, '"replayed":true', 'the reads before the ask were answered from the journal')
          }),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    turnTimeout,
  )
})
