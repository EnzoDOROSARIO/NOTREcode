import { assert, describe, it } from '@effect/vitest'
import { OperationFailed } from '@maocode/kernel'
import { Cause, Schema } from 'effect'
import { cliErrors } from '../src/errors.ts'

/**
 * What a person reads when a command fails (TRACKER G6): one sentence saying what went wrong, then one `→ <hint>` line
 * saying what to do next. The kernel kinds (`SchemaError`, `UnknownOperation`, `OperationFailed`), an Effect `Cause` and
 * a value nothing could name are the renderer's problem, never the reader's — and only with `--verbose` may it add the
 * tags and the cause chain, between the sentence and the hint.
 */

/** The sentence the renderer must print once: no tag, no `Cause([Fail(…)])`, no `[object Object]`. */
const messageLines = (text: string): ReadonlyArray<string> => text.split('\n').filter(line => line.startsWith('error: '))

const occurrences = (text: string, needle: string): number => text.split(needle).length - 1

const assertOnePlainSentence = (text: string, expected: string) => {
  const messages = messageLines(text)
  assert.strictEqual(messages.length, 1, `one message line, got:\n${text}`)
  assert.strictEqual(messages[0], `error: ${expected}`)
  assert.strictEqual(occurrences(messages[0] ?? '', expected), 1, `the sentence prints once, got:\n${messages[0]}`)
  for (const internal of ['_tag', 'Cause([', 'Fail(', 'SchemaError', 'ParseError', 'OperationFailed', '[object Object]']) {
    assert.notInclude(text, internal, `no internal name, got:\n${text}`)
  }
  const last = text.split('\n').at(-1) ?? ''
  assert.isTrue(last.startsWith('→ '), `the hint is last, got:\n${text}`)
}

describe('a failure renders as one plain sentence, then its hint', () => {
  it('a cause chain that repeats its message prints it once', () => {
    const same = () => Cause.fail({ _tag: 'ThreadNotFound', message: 'thread nope', thread: 'nope' })
    const chain = Cause.combine(same(), Cause.combine(same(), same()))
    assertOnePlainSentence(cliErrors.render(chain), 'thread nope')
    assertOnePlainSentence(cliErrors.render(new Error('thread nope', { cause: new Error('thread nope', { cause: new Error('thread nope') }) })), 'thread nope')
  })

  it('a decode error says the operation got an answer it could not read', () => {
    const decoded = Schema.decodeUnknownExit(Schema.Struct({ id: Schema.String }))({ nope: 1 })
    assert.strictEqual(decoded._tag, 'Failure')
    const parseError = decoded._tag === 'Failure' ? Cause.squash(decoded.cause) : undefined
    assertOnePlainSentence(
      cliErrors.render(new OperationFailed({ operationId: 'threads.list', error: parseError })),
      'threads.list got an answer it could not read',
    )
    // A command that names its operation says the same sentence, without the tag either.
    const commandFailure = cliErrors.renderCommandError(new OperationFailed({ operationId: 'threads.list', error: parseError }))
    assert.strictEqual(commandFailure.message, 'threads.list got an answer it could not read')
    assert.notInclude(commandFailure.message, 'Missing key')
  })

  it('a failure nothing can name still reads as a sentence', () => {
    assertOnePlainSentence(
      cliErrors.render({ _tag: 'UnknownOperation', operationId: 'threads.lst' }),
      'threads.lst is not an operation this installation provides',
    )
    assertOnePlainSentence(cliErrors.render({ nothing: 'recognisable' }), '{"nothing":"recognisable"}')
  })

  it('--verbose alone adds the tag and the cause chain, and the hint stays last', () => {
    const chain = Cause.combine(
      Cause.fail({ _tag: 'ThreadNotFound', message: 'thread nope', thread: 'nope' }),
      Cause.fail({ _tag: 'ThreadNotFound', message: 'thread nope', thread: 'nope' }),
    )
    const quiet = cliErrors.render(chain)
    assert.notInclude(quiet, 'ThreadNotFound', 'the tag is not a person’s answer')
    const verbose = cliErrors.render(chain, { verbose: true })
    assert.include(verbose, 'ThreadNotFound')
    assert.strictEqual(messageLines(verbose).length, 1, `still one sentence, got:\n${verbose}`)
    assert.isTrue((verbose.split('\n').at(-1) ?? '').startsWith('→ '), `the hint stays last, got:\n${verbose}`)
    assertOnePlainSentence(cliErrors.render(chain, { verbose: false }), 'thread nope')
  })
})
