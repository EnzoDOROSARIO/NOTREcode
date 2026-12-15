// The import order is the point of this file: `../src/start.ts` enables Effect Schema's JIT compiler as its first import
// (verification/bench/schema-compilers/README.md), and every codec below must be constructed after that, or the enable misses them.
import '../src/start.ts'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { ClientFrame, Participant, ServerFrame } from '@notrecode/transport'
import { Effect, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * The compiled decoders must agree with the interpreter on the contracts this process validates every crossing of.
 *
 * The compiled paths are `decode`, `is` and `make`; each is exercised on a real payload, and each refusal is checked for
 * its tag, because a compiled decoder that silently accepted a bad value or reported a different error would be worse
 * than the interpreter it replaced. The cases are the shapes the codebase actually has: a tagged union decoded on every
 * frame, a struct whose field is a `Schema.suspend` recursion (`Participant.onBehalfOf`), and a type guard.
 *
 * Payloads go in as JSON text, the way every boundary in this codebase receives them, so the decode also crosses
 * `fromJsonString` and the compiled fast path has to agree with the interpreter on both halves. Agreeing is only worth
 * anything if the tests above ran compiled decoders: the last case proves the compiler this process installs really
 * generates the source, and compares those answers with a process that never imports `start.ts`.
 */
const decodeClientFrame = Schema.decodeUnknownSync(Schema.fromJsonString(ClientFrame))
const decodeServerFrame = Schema.decodeUnknownSync(Schema.fromJsonString(ServerFrame))
const decodeParticipant = Schema.decodeUnknownSync(Schema.fromJsonString(Participant))

/** The tag of a refusal, so a test can assert it without depending on chai's object matching of a class. */
const tagOf = (error: unknown): string => (error instanceof Object && '_tag' in error ? String(error._tag) : 'unknown')

/** The refusal a call produced. */
const refusal = (call: () => void): string => {
  try {
    call()
    return 'accepted'
  } catch (error) {
    return tagOf(error)
  }
}

describe('the JIT-compiled schema decoders', () => {
  it('decode a tagged union frame to the same value as the interpreter', () => {
    const frame: typeof ClientFrame.Type = { _tag: 'Invoke', id: 'r-1', operation: 'threads.list', input: { limit: 50 } }
    assert.deepEqual(decodeClientFrame(JSON.stringify(frame)), frame)
  })

  it('refuse a frame whose field has the wrong type, with a schema error', () => {
    assert.equal(
      refusal(() => decodeClientFrame(JSON.stringify({ _tag: 'Invoke', id: 42, operation: 'threads.list', input: {} }))),
      'SchemaError',
    )
  })

  it('decode a nested struct with a recursive field', () => {
    const welcome: typeof ServerFrame.Type = {
      _tag: 'Welcome',
      participant: { id: 'web-1', kind: 'human' },
      generation: { id: 7, identity: 'sha256:00', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] },
      protocol: 2,
    }
    assert.deepEqual(decodeServerFrame(JSON.stringify(welcome)), welcome)
  })

  it('refuse a ServerFrame missing its payload', () => {
    assert.equal(
      refusal(() => decodeServerFrame(JSON.stringify({ _tag: 'Result', id: 'r-1' }))),
      'SchemaError',
    )
  })

  it('decode and guard a schema whose recursion is a Schema.suspend', () => {
    const participant: typeof Participant.Type = { id: 'agent-1', kind: 'agent', onBehalfOf: { id: 'human-1', kind: 'human' } }
    assert.deepEqual(decodeParticipant(JSON.stringify(participant)), participant)
    assert.isTrue(Schema.is(Participant)(participant))
    assert.isFalse(Schema.is(Participant)({ id: 'agent-1', kind: 'not-a-kind' }))
    assert.equal(
      refusal(() => decodeParticipant(JSON.stringify({ id: 'agent-1', kind: 'agent', onBehalfOf: { id: 'x' } }))),
      'SchemaError',
    )
  })
})

/**
 * One payload both processes decode: `contract` names the codec in each process's own copy of the contract, `json` is
 * the text a boundary hands over. The valid and invalid halves are the ones the cases above assert one by one, so the
 * comparison covers the values and the refusal tags.
 */
const payloads = [
  {
    name: 'a valid Invoke frame',
    contract: 'ClientFrame',
    json: JSON.stringify({ _tag: 'Invoke', id: 'r-1', operation: 'threads.list', input: { limit: 50 } }),
  },
  {
    name: 'an Invoke frame whose id is a number',
    contract: 'ClientFrame',
    json: JSON.stringify({ _tag: 'Invoke', id: 42, operation: 'threads.list', input: {} }),
  },
  {
    name: 'a valid Welcome frame',
    contract: 'ServerFrame',
    json: JSON.stringify({
      _tag: 'Welcome',
      participant: { id: 'web-1', kind: 'human' },
      generation: { id: 7, identity: 'sha256:00', plugins: [], changes: { added: [], removed: [], changed: [] }, diagnostics: [] },
      protocol: 2,
    }),
  },
  { name: 'a Result frame without its payload', contract: 'ServerFrame', json: JSON.stringify({ _tag: 'Result', id: 'r-1' }) },
  {
    name: 'a participant delegating to another',
    contract: 'Participant',
    json: JSON.stringify({ id: 'agent-1', kind: 'agent', onBehalfOf: { id: 'human-1', kind: 'human' } }),
  },
  {
    name: 'a participant whose delegate has no kind',
    contract: 'Participant',
    json: JSON.stringify({ id: 'agent-1', kind: 'agent', onBehalfOf: { id: 'x' } }),
  },
] as const

const contractOf = (contract: (typeof payloads)[number]['contract']) =>
  contract === 'ServerFrame' ? ServerFrame : contract === 'Participant' ? Participant : ClientFrame

/** A decode's answer: the value it produced as JSON text, or the tag of the refusal. */
const Outcome = Schema.Union([Schema.Struct({ name: Schema.String, ok: Schema.String }), Schema.Struct({ name: Schema.String, refused: Schema.String })])
type Outcome = typeof Outcome.Type

/** What the report the child prints decodes to: its answers, and how much source it generated while decoding. */
const Report = Schema.Struct({ generated: Schema.Number, results: Schema.Array(Outcome) })
const decodeReport = Schema.decodeUnknownSync(Schema.fromJsonString(Report))

const outcomeHere = (payload: (typeof payloads)[number]): Outcome => {
  try {
    const decode = Schema.decodeUnknownSync(Schema.fromJsonString(contractOf(payload.contract)))
    return { name: payload.name, ok: JSON.stringify(decode(payload.json)) }
  } catch (error) {
    return { name: payload.name, refused: tagOf(error) }
  }
}

/**
 * How many times `globalThis.Function` was called while `run` ran. The JIT compiler builds every decoder's source there
 * (`SchemaJITCompiler.compiler` calls `globalThis.Function("ast", "R", "resolve", source)` once per compiled decoder and
 * probes it once with `"return true"`), and the interpreter never calls it at all: a compile-enabled process counts
 * something above zero for a decoder it has not built yet, an interpreted one counts nothing.
 */
const countCodeGeneration = (run: () => void): number => {
  const construct = globalThis.Function
  let generated = 0
  const counting = (...args: ReadonlyArray<string>): Function => {
    generated += 1
    return construct(...args)
  }
  Object.defineProperty(globalThis, 'Function', { value: counting, configurable: true, writable: true })
  try {
    run()
  } finally {
    Object.defineProperty(globalThis, 'Function', { value: construct, configurable: true, writable: true })
  }
  return generated
}

/**
 * The interpreter's half, as a script for a `node` child: it imports the contract source and `effect` and nothing else,
 * so no compiler is installed, and it reports how much source it generated while decoding — which must be none — beside
 * its answers in the same shape the case compares against.
 */
const interpreterScript = `
const [source, payloads] = process.argv.slice(1)
const contracts = await import(source)
const { Schema } = await import('effect')
const construct = globalThis.Function
let generated = 0
Object.defineProperty(globalThis, 'Function', {
  value: (...args) => {
    generated += 1
    return construct(...args)
  },
  configurable: true,
  writable: true,
})
const outcome = (payload) => {
  try {
    return { name: payload.name, ok: JSON.stringify(Schema.decodeUnknownSync(Schema.fromJsonString(contracts[payload.contract]))(payload.json)) }
  } catch (error) {
    return { name: payload.name, refused: error instanceof Object && '_tag' in error ? String(error._tag) : 'unknown' }
  }
}
const results = JSON.parse(payloads).map(outcome)
Object.defineProperty(globalThis, 'Function', { value: construct, configurable: true, writable: true })
console.log(JSON.stringify({ generated, results }))
`

describe('the compiler this process installs', () => {
  /**
   * The enable import is a side effect no assertion can see from the decoded values alone: the interpreter answers every
   * payload above identically, so the cases above pass with `start.ts` untouched and with its enable import deleted.
   * This case is the one that fails then — it reads the compiler's own footprint (generated source) and compares the
   * answers it produced with a process that never imports `start.ts`.
   *
   * Spawned because a process-wide install cannot be uninstalled in the same process: the interpreter has to be a graph
   * that never loaded the enable module. The child imports `protocol.ts` directly, outside `node_modules`, so Node's
   * type stripping loads the same contracts this process decodes.
   */
  it.live('generates the decoders and agrees with a process that never installs it', () =>
    Effect.gen(function* () {
      let compiled: ReadonlyArray<Outcome> = []
      const generated = countCodeGeneration(() => {
        compiled = payloads.map(outcomeHere)
      })
      assert.isAbove(generated, 0, 'this process built no decoder source: the JIT compiler is not installed')

      const source = new URL('../../../packages/transport/src/protocol.ts', import.meta.url).href
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const printed = yield* Effect.scoped(
        Effect.gen(function* () {
          const child = yield* spawner.spawn(
            ChildProcess.make('node', ['--input-type=module', '-e', interpreterScript, source, JSON.stringify(payloads)], { stdin: 'ignore' }),
          )
          const [stdout, stderr, exitCode] = yield* Effect.all(
            [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
            { concurrency: 'unbounded' },
          )

          const code = Number(exitCode)
          assert.equal(code, 0, `the interpreter child exited ${code}: ${stderr}`)
          return stdout
        }),
      )
      const report = decodeReport(printed)
      assert.equal(report.generated, 0, 'the child generated decoder source: it is not the interpreter')
      assert.deepEqual(compiled, report.results, 'the compiled decoders and the interpreter disagree')
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
