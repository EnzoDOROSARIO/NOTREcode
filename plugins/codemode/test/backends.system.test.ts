import { assert, describe, it } from '@effect/vitest'
import { withApproval } from '@notrecode/kernel/approval'
import { ApprovalRequired } from '@notrecode/kernel/errors'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { agent as agentCaller } from '@notrecode/kernel-test/invocation'
import { Effect, Ref } from 'effect'
import { type CodemodeSettings, codeRun, type CodeRunOutput } from '../src/contracts.ts'
import { approvals, kernelLayer, type Ledger, makeLedger } from './harness.ts'

/**
 * The same plain-JavaScript cases against every `codemode.run` backend: `process` (a `node --permission` child with a V8
 * context per program), `psychoscript` and `quickjs` (interpreters, inside that same child). All sit behind one
 * `ProgramRequest → ProgramOutcome` contract, so the outcome a program sees must not depend on the backend.
 */
const processTimeout = 20_000

type Backend = NonNullable<CodemodeSettings['backend']>

const agent = agentCaller('agent:coder', { scope: { thread: 'thread-1' }, correlationId: 'run-1' })

const valueOf = (output: CodeRunOutput) => {
  assert.isTrue(output.ok, `program failed: ${JSON.stringify(output.error)}`)
  return output.value
}

describe.each<Backend>(['process', 'psychoscript', 'quickjs'])('codemode.run on the %s backend', backend => {
  const withKernel = <A, E>(ledger: Ledger, effect: Effect.Effect<A, E, Kernel>, settings: CodemodeSettings = {}) =>
    Effect.provide(effect, kernelLayer({ ledger, settings: { ...settings, backend } }))
  const run = (code: string, timeoutMs?: number) =>
    Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(codeRun, timeoutMs === undefined ? { code } : { code, timeoutMs }))

  it.effect(
    'a program reaches no process, network, timers or code generation',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(
          ledger,
          run(`
            const attempt = async probe => {
              try { await probe(); return 'reached' } catch (error) { return 'blocked' }
            }
            return {
              process: typeof process,
              fetch: typeof fetch,
              setTimeout: typeof setTimeout,
              dynamicImport: await attempt(() => import('fs')),
              evalCall: await attempt(() => eval('1 + 1')),
              functionConstructor: await attempt(() => Function('return 1')()),
              hostFunction: await attempt(() => api.math.add.constructor('return 1')()),
              apiFrozen: Object.isFrozen(api) && Object.isFrozen(api.math),
            }
          `),
        )
        assert.deepStrictEqual(valueOf(output), {
          process: 'undefined',
          fetch: 'undefined',
          setTimeout: 'undefined',
          dynamicImport: 'blocked',
          evalCall: 'blocked',
          functionConstructor: 'blocked',
          hostFunction: 'blocked',
          apiFrozen: true,
        })
      }),
    processTimeout,
  )

  it.effect(
    'a static import is a syntax error',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run(`}); import net from 'net'; (async () => {`))
        assert.isFalse(output.ok)
        assert.strictEqual(output.error?.name, 'SyntaxError')
      }),
    processTimeout,
  )

  it.live(
    'a runaway program is stopped at the time limit with the logs it wrote before it',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        // The limit counts from the start line, so a cold child's boot (and psychoscript's import) is inside it.
        const output = yield* withKernel(ledger, run(`console.log('before the timeout'); while (true) {}`, 2_000))
        assert.isFalse(output.ok)
        assert.strictEqual(output.error?.name, 'Timeout')
        assert.include(output.error?.message ?? '', '2000 ms')
        assert.deepStrictEqual(output.logs, ['before the timeout'])
      }),
    processTimeout,
  )

  it.effect(
    'a program that logs two lines and then throws fails with both lines, its name, message and line',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run(`console.log('first', { n: 1 })\nconsole.warn('second')\nthrow new TypeError('stopped on purpose')`))
        assert.isFalse(output.ok)
        assert.deepInclude(output.error, { name: 'TypeError', message: 'stopped on purpose', line: 3, tag: null })
        assert.deepStrictEqual(output.logs, ['first {"n":1}', 'warn: second'])
      }),
    processTimeout,
  )

  it.effect(
    'console output and the returned value are capped',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const logs = yield* withKernel(ledger, run(`for (let i = 0; i < 1000; i++) console.log('line ' + i + ' ' + 'x'.repeat(80)); return 'done'`), {
          limits: { maxLogBytes: 2_048 },
        })
        assert.strictEqual(valueOf(logs), 'done')
        assert.isTrue(logs.truncated)
        assert.isAtMost(
          logs.logs.reduce((total, line) => total + line.length + 1, 0),
          2_048,
        )
        assert.strictEqual(logs.logs[0], `line 0 ${'x'.repeat(80)}`)

        const big = yield* withKernel(ledger, run(`return 'y'.repeat(100_000)`), { limits: { maxResultBytes: 1_000 } })
        assert.isTrue(big.truncated)
        const value = valueOf(big)
        assert.isString(value)
        assert.isBelow(typeof value === 'string' ? value.length : Infinity, 1_100)
      }),
    processTimeout,
  )

  it.effect(
    'a program calls operations, runs calls in parallel and catches an operation error',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(
          ledger,
          run(`
            const total = (await api.math.add({ a: 2, b: 40 })).sum
            const [note, other] = await Promise.all([api.notes.get({ name: 'todo' }), api.math.add({ a: 1, b: 1 })])
            let missing = ''
            try { await api.notes.get({ name: 'nope' }) } catch (error) {
              if (error instanceof OperationError) missing = error.tag + ' ' + error.operationId + ': ' + error.message
            }
            console.log('checked', total)
            return { total, text: note.text, other: other.sum, missing }
          `),
        )
        assert.deepStrictEqual(valueOf(output), { total: 42, text: 'write tests', other: 2, missing: 'NoteMissing notes.get: Use notes.get with name "todo".' })
        assert.deepStrictEqual(output.logs, ['checked 42'])
        assert.deepStrictEqual(
          output.calls.map(call => [call.operationId, call.ok]),
          [
            ['math.add', true],
            ['notes.get', true],
            ['math.add', true],
            ['notes.get', false],
          ],
        )
      }),
    processTimeout,
  )

  it.effect(
    'an uncaught operation error ends the program with its tag, and a call outside the api is refused',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const output = yield* withKernel(ledger, run(`const a = 1\nawait api.math.add({ a: 'one', b: 2 })\nreturn a`))
        assert.isFalse(output.ok)
        assert.deepInclude(output.error, { name: 'OperationError', tag: 'InvalidInput' })

        const unknown = yield* withKernel(ledger, run(`return typeof api.shell`))
        assert.strictEqual(valueOf(unknown), 'undefined', 'only the allowed operations are in the api')
      }),
    processTimeout,
  )

  it.effect(
    'an approval Ask parks the program and the approved re-run replays the completed call',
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
            assert.strictEqual(yield* Ref.get(ledger.bumps), 1)

            const grant = approvals.issue({ operationId: 'codemode.run', input, by: 'local' })
            const resumed = yield* kernel.invoke(codeRun, input).pipe(withApproval(grant), withInvocation(agent))
            assert.deepStrictEqual(valueOf(resumed), { bumped: { count: 1 }, recorded: { participant: 'agent:coder', note: 'hi' } })
            assert.strictEqual(yield* Ref.get(ledger.bumps), 1, 'the replayed call did not run again')
          }),
        )
      }),
    processTimeout,
  )

  it.effect(
    'two programs on pre-started children share no state',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        yield* withKernel(
          ledger,
          Effect.gen(function* () {
            assert.strictEqual(valueOf(yield* run(`Math.leak = 1; return typeof Math.leak`)), 'number')
            assert.strictEqual(valueOf(yield* run(`return typeof Math.leak`)), 'undefined')
          }),
          { prestart: true },
        )
      }),
    processTimeout,
  )
})

describe('codemode.run backends differ only in the language they take', () => {
  const withBackend = <A, E>(ledger: Ledger, backend: Backend, effect: Effect.Effect<A, E, Kernel>) =>
    Effect.provide(effect, kernelLayer({ ledger, settings: { backend } }))
  const run = (code: string) => Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(codeRun, { code }))

  it.effect(
    'process and quickjs strip TypeScript types; psychoscript takes plain JavaScript and names the line of a type annotation',
    () =>
      Effect.gen(function* () {
        const ledger = yield* makeLedger
        const typed = `const a = 1\nconst b: number = 2\nreturn a + b`
        assert.strictEqual(valueOf(yield* withBackend(ledger, 'process', run(typed))), 3)
        assert.strictEqual(valueOf(yield* withBackend(ledger, 'quickjs', run(typed))), 3)
        const output = yield* withBackend(ledger, 'psychoscript', run(typed))
        assert.isFalse(output.ok)
        assert.deepInclude(output.error, { name: 'SyntaxError', line: 2 })
      }),
    processTimeout,
  )
})
