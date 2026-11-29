import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { makeRedactor } from '../src/redaction.ts'
import { cleanLines, leakCorpus } from './fixtures/leak-corpus.ts'

/**
 * The corpus is what `redaction.preview` applies: `makeRedactor` with no settings builds the default rules (`Secrets`
 * plus the home prefix), and the preview operation is `redactor.text`. Collecting the survivors and comparing once
 * reports every shape the rules miss in one run, instead of stopping at the first.
 */
const survivors = (text: string, markers: ReadonlyArray<string>, secrets: ReadonlyArray<string>) => [
  ...markers.filter(marker => !text.includes(marker)).map(marker => `missing ${marker}`),
  ...secrets.filter(secret => text.includes(secret)).map(secret => `leaked ${secret}`),
]

describe('federation: the redaction corpus', () => {
  it.effect('every known leak shape comes out redacted', () =>
    Effect.gen(function* () {
      const redactor = yield* makeRedactor(undefined)
      const missed = leakCorpus.flatMap(entry => {
        const result = redactor.text(entry.text)
        const problems = result.redactions === 0 ? ['no rule fired'] : survivors(result.text, entry.markers, entry.secrets)
        return problems.map(problem => `${entry.shape}: ${problem}`)
      })
      assert.deepStrictEqual(missed, [])
    }),
  )

  it.effect('ordinary prose and code crosses untouched', () =>
    Effect.gen(function* () {
      const redactor = yield* makeRedactor(undefined)
      const damaged = cleanLines.flatMap(line => {
        const result = redactor.text(line)
        return result.redactions === 0 && result.text === line ? [] : [`${line} → ${result.text} (${result.rules.join(', ')})`]
      })
      assert.deepStrictEqual(damaged, [])
    }),
  )
})
