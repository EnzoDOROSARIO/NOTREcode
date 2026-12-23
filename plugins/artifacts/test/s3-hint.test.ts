import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Exit, Layer, Schema } from 'effect'
import { artifactsPlugin } from '../src/plugin.ts'

/**
 * A bucket-backed installation that cannot be used says how to make it usable. The hint is commands a person runs, not
 * a JSON document to hand-edit: `notre config set artifacts.<store> '<block>'` writes the block in one command, and each
 * credential is a `secret:<ALIAS>` reference whose value `notre secrets set <ALIAS>` stores, never a credential in the
 * text.
 */
const FailureShape = Schema.Struct({ _tag: Schema.String, message: Schema.String, hint: Schema.String })

/** The typed failure of an exit, decoded so a test reads real fields instead of casting `unknown`. */
const failureOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) return assert.fail('expected a failure')
  const reason = exit.cause.reasons.find(reason => reason._tag === 'Fail')
  if (reason?._tag !== 'Fail') return assert.fail('expected a typed failure')
  return Schema.decodeUnknownSync(FailureShape)(reason.error)
}

/** One hint for a store that has no block: the plugin's own setup fails with it, so this is the text a person reads. */
const hintOf = (kind: 's3' | 'r2') =>
  Effect.gen(function* () {
    const failure = failureOf(yield* Effect.exit(Effect.scoped(artifactsPlugin({ root: '/tmp/artifacts-hint-test', store: kind }).setup)))

    assert.strictEqual(failure._tag, 'ArtifactStorageFailure')
    return failure.hint
  }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }))))

const spansOf = (hint: string) => [...hint.matchAll(/`([^`]+)`/gu)].map(match => match[1] ?? '')

const commandsOf = (hint: string) => spansOf(hint).filter(span => span.startsWith('notre '))

const quotedOf = (command: string) => /'([^']*)'/u.exec(command)?.[1]

const SecretRef = /^secret:[A-Za-z0-9_]+$/u

describe('S3 and R2 configuration hint', () => {
  it.live('names the block as one `notre config set` command whose JSON parses, and a `notre secrets set` for each credential', () =>
    Effect.forEach(['s3', 'r2'] as const, kind =>
      Effect.gen(function* () {
        const hint = yield* hintOf(kind)
        const block = commandsOf(hint).find(command => command.startsWith(`notre config set artifacts.${kind}`))
        assert.isDefined(block, `the hint writes the block with one command: ${hint}`)
        const parsed = JSON.parse(quotedOf(block ?? '') ?? 'null')
        assert.deepStrictEqual(
          Object.keys(parsed).sort(),
          kind === 's3' ? ['accessKeyId', 'bucket', 'endpoint', 'secretAccessKey'] : ['accessKeyId', 'accountId', 'bucket', 'secretAccessKey'],
        )
        for (const field of ['accessKeyId', 'secretAccessKey'] as const) {
          const reference: string = parsed[field]
          if (!SecretRef.test(reference)) return assert.fail(`${field} is a secret reference, never a credential: ${reference}`)
          assert.include(hint, `notre secrets set ${reference.slice('secret:'.length)}`, `the hint names where ${reference} is stored`)
        }
      }),
    ),
  )

  it.live('is commands all the way through: no JSON document to hand-edit outside a span', () =>
    Effect.forEach(['s3', 'r2'] as const, kind =>
      Effect.map(hintOf(kind), hint => {
        // A `{` outside a code span is the defect this replaced: an object to paste into a config file by hand.
        const outside = spansOf(hint).reduce((rest, span) => rest.replaceAll(span, ''), hint)
        assert.notInclude(outside, '{', `no JSON block outside a command: ${outside}`)
        assert.notInclude(hint, 'export NOTRECODE_SECRET_<', 'the value goes in through `notre secrets set`, not an export')
      }),
    ),
  )
})
