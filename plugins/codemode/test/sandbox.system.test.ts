import { assert, describe, it } from '@effect/vitest'
import { withApproval } from '@notrecode/kernel/approval'
import { ApprovalRequired } from '@notrecode/kernel/errors'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent as agentCaller } from '@notrecode/kernel-test/invocation'
import { Effect, Ref } from 'effect'
import { codeRun, type CodeRunOutput } from '../src/contracts.ts'
import { approvals, kernelLayer, type Ledger, makeLedger } from './harness.ts'

/** Each program is a fresh `node --permission` process: ~150 ms on an M-series laptop, more on a loaded CI worker. */
const processTimeout = 15_000

const run = (code: string, timeoutMs?: number) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(codeRun, timeoutMs === undefined ? { code } : { code, timeoutMs }))

const withKernel = <A, E>(ledger: Ledger, effect: Effect.Effect<A, E, Kernel>, limits?: { readonly maxLogBytes?: number; readonly maxResultBytes?: number }) =>
  Effect.provide(effect, kernelLayer({ ledger, settings: limits === undefined ? {} : { limits } }))

const agent = agentCaller('agent:coder', { scope: { thread: 'thread-1' }, correlationId: 'run-1' })

const valueOf = (output: CodeRunOutput) => {
  assert.isTrue(output.ok, `program failed: ${JSON.stringify(output.error)}`)
  return output.value
}

describe('codemode.run sandbox', () => {
  it.effect(
    'a program cannot reach process, modules, network, code generation or the host realm',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(
          ledger,
          run(`
            const attempt = async (probe: () => unknown) => {
              try { return String(await probe()) } catch (error) { return 'blocked: ' + (error as Error).name }
            }
            return {
              process: typeof process,
              require: typeof require,
              fetch: typeof fetch,
              buffer: typeof Buffer,
              setTimeout: typeof setTimeout,
              dynamicImport: await attempt(() => import('fs')),
              evalCall: await attempt(() => eval('1 + 1')),
              functionConstructor: await attempt(() => Function('return process')()),
              hostFunction: await attempt(() => api.math.add.constructor('return process')()),
              hostFunctionOfFunction: await attempt(() => (api.math.add as any).constructor.constructor('return globalThis.process')()),
              apiFrozen: Object.isFrozen(api) && Object.isFrozen(api.math),
            }
          `),
        )
        assert.deepStrictEqual(valueOf(output), {
          process: 'undefined',
          require: 'undefined',
          fetch: 'undefined',
          buffer: 'undefined',
          setTimeout: 'undefined',
          dynamicImport: 'blocked: TypeError',
          evalCall: 'blocked: EvalError',
          functionConstructor: 'blocked: EvalError',
          hostFunction: 'blocked: EvalError',
          hostFunctionOfFunction: 'blocked: EvalError',
          apiFrozen: true,
        })
      }),
    processTimeout,
  )

  it.effect(
    'a static import is a syntax error, not a way out of the wrapper',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const escape = yield* withKernel(ledger, run(`}); import net from 'net'; (async () => {`))
        assert.isFalse(escape.ok)
        assert.strictEqual(escape.error?.name, 'SyntaxError')
      }),
    processTimeout,
  )

  // Real time: the limit is a wall clock in the parent, and TestClock would never reach it.
  it.live(
    'a runaway program is killed at the time limit',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run('while (true) {}', 300))
        assert.isFalse(output.ok)
        assert.strictEqual(output.error?.name, 'Timeout')
        assert.include(output.error?.message ?? '', '300 ms')
      }),
    processTimeout,
  )

  // Plans/17 E3: the child streams each line to the host as it is written, so a kill at the time limit keeps them.
  it.live(
    'a program killed at the time limit returns the logs it wrote before it',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run(`console.log('before the timeout'); await new Promise(() => {}); return 'never'`, 300))
        assert.isFalse(output.ok)
        assert.strictEqual(output.error?.name, 'Timeout')
        assert.deepStrictEqual(output.logs, ['before the timeout'], 'the logs written before the kill reach the host')
      }),
    processTimeout,
  )

  it.effect(
    'a program that logs two lines and then throws fails with both lines in logs',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run(`console.log('first'); console.warn('second'); throw new Error('stopped on purpose')`))
        assert.isFalse(output.ok)
        assert.strictEqual(output.error?.name, 'Error')
        assert.strictEqual(output.error?.message, 'stopped on purpose')
        assert.deepStrictEqual(output.logs, ['first', 'warn: second'])
      }),
    processTimeout,
  )

  it.effect(
    'console output and the returned value are capped',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const logs = yield* withKernel(ledger, run(`for (let i = 0; i < 1000; i++) console.log('line ' + i + ' ' + 'x'.repeat(80)); return 'done'`), {
          maxLogBytes: 2_048,
        })
        assert.strictEqual(valueOf(logs), 'done')
        assert.isTrue(logs.truncated)
        assert.isAtMost(
          logs.logs.reduce((total, line) => total + line.length + 1, 0),
          2_048,
        )
        assert.strictEqual(logs.logs[0], `line 0 ${'x'.repeat(80)}`)

        const big = yield* withKernel(ledger, run(`return 'y'.repeat(100_000)`), { maxResultBytes: 1_000 })
        assert.isTrue(big.truncated)
        const value = valueOf(big)
        assert.isString(value)
        assert.isBelow(typeof value === 'string' ? value.length : Infinity, 1_100)
      }),
    processTimeout,
  )

  it.effect(
    'a program calls two operations through the typed api and catches an operation error',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(
          ledger,
          run(`
            const total: number = (await api.math.add({ a: 2, b: 40 })).sum
            const note = await api.notes.get({ name: 'todo' })
            let missing = ''
            try { await api.notes.get({ name: 'nope' }) } catch (error) {
              if (error instanceof OperationError) missing = error.tag + ': ' + error.message
            }
            console.log('checked', total)
            return { total, text: note.text, missing }
          `),
        )
        assert.deepStrictEqual(valueOf(output), { total: 42, text: 'write tests', missing: 'NoteMissing: Use notes.get with name "todo".' })
        assert.deepStrictEqual(output.logs, ['checked 42'])
        assert.deepStrictEqual(
          output.calls.map(call => [call.operationId, call.ok, call.replayed]),
          [
            ['math.add', true, false],
            ['notes.get', true, false],
            ['notes.get', false, false],
          ],
        )
      }),
    processTimeout,
  )

  it.effect(
    'an uncaught operation error ends the program with its tag and line',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run(`const a = 1\nawait api.math.add({ a: 'one', b: 2 })\nreturn a`))
        assert.isFalse(output.ok)
        assert.deepInclude(output.error, { name: 'OperationError', tag: 'InvalidInput' })
      }),
    processTimeout,
  )

  it.effect(
    'an approval Ask parks the program; the approved re-run replays completed calls and runs the asked call as the agent',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const input = {
          code: `const bumped = await api.ledger.bump({})\nconst recorded = await api.ledger.record({ note: 'hi' })\nreturn { bumped, recorded }`,
        }
        yield* withKernel(
          ledger,
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const parked = yield* kernel.invoke(codeRun, input).pipe(withInvocation(agent), Effect.flip)
            assert.instanceOf(parked, ApprovalRequired)
            assert.strictEqual(parked._tag === 'ApprovalRequired' ? parked.operationId : '', 'codemode.run')
            assert.include(parked._tag === 'ApprovalRequired' ? parked.reason : '', 'ledger.record')
            assert.strictEqual(yield* Ref.get(ledger.bumps), 1, 'the call before the ask ran once')
            assert.deepStrictEqual(yield* Ref.get(ledger.records), [], 'the asked call did not run')

            const grant = approvals.issue({ operationId: 'codemode.run', input, by: 'local' })
            const resumed = yield* kernel.invoke(codeRun, input).pipe(withApproval(grant), withInvocation(agent))
            assert.deepStrictEqual(valueOf(resumed), { bumped: { count: 1 }, recorded: { participant: 'agent:coder', note: 'hi' } })
            assert.deepStrictEqual(
              resumed.calls.map(call => [call.operationId, call.replayed]),
              [
                ['ledger.bump', true],
                ['ledger.record', false],
              ],
            )
            assert.strictEqual(yield* Ref.get(ledger.bumps), 1, 'the replayed call did not run again')
            assert.deepStrictEqual(yield* Ref.get(ledger.records), ['agent:coder'], 'the approved call kept the agent as its participant')

            const again = yield* kernel.invoke(codeRun, input).pipe(withInvocation(agent), Effect.flip)
            assert.strictEqual(again._tag, 'ApprovalRequired', 'a completed program left no journal: a new run asks again')
            assert.strictEqual(yield* Ref.get(ledger.bumps), 2)
          }),
        )
      }),
    processTimeout,
  )
})
